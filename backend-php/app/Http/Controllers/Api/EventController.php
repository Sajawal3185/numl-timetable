<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Resources\EventResource;
use App\Models\Department;
use App\Models\Event;
use App\Models\User;
use App\Support\Roles;
use Carbon\Carbon;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\QueryException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Http\Response;
use Illuminate\Validation\Rule;

/**
 * Institutional event calendar.
 * Reading needs a login. Create, change and delete are for coordinators
 * on their own department's events and admins for any event.
 * University-wide events are admins only.
 */
class EventController extends Controller
{
    private const DB_CONSTRAINT = 'Database constraint violation (e.g., end_date cannot be earlier than start_date)';

    private const OWN_DEPARTMENT = "You can only manage your own department's events";

    public function index(Request $request): AnonymousResourceCollection
    {
        $q = $request->validate([
            'month' => ['nullable', 'string'],
            'from_date' => ['nullable', 'date_format:Y-m-d'],
            'to_date' => ['nullable', 'date_format:Y-m-d'],
            'event_type' => ['nullable', Rule::in(Event::TYPES)],
            'department_id' => ['nullable', 'integer'],
            'skip' => ['sometimes', 'integer', 'min:0'],
            'limit' => ['sometimes', 'integer', 'min:1', 'max:500'],
        ]);

        $from = $q['from_date'] ?? null;
        $to = $q['to_date'] ?? null;

        if (($q['month'] ?? '') !== '') {
            [$from, $to] = $this->monthRange($q['month']);
        }

        if ($from && $to && $to < $from) {
            abort(422, 'to_date cannot be before from_date');
        }

        $events = Event::query()->orderBy('start_date')->orderBy('id')
            ->when($to, fn (Builder $b, $d) => $b->where('start_date', '<=', $d))
            ->when($from, fn (Builder $b, $d) => $b->whereRaw(
                'COALESCE(end_date, start_date) >= ?',
                [$d]
            ))
            ->when($q['event_type'] ?? null, fn (Builder $b, $type) => $b->where('event_type', $type))
            ->when($q['department_id'] ?? null, fn (Builder $b, $id) => $b->where(
                fn (Builder $w) => $w->where('department_id', $id)->orWhereNull('department_id')
            ))
            ->skip((int) ($q['skip'] ?? 0))
            ->take((int) ($q['limit'] ?? 200))
            ->get();

        return EventResource::collection($events);
    }

    public function show(int $eventId): EventResource
    {
        return new EventResource($this->find($eventId));
    }

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'title' => ['required', 'string', 'min:1', 'max:200'],
            'event_type' => ['required', Rule::in(Event::TYPES)],
            'description' => ['nullable', 'string'],
            'start_date' => ['required', 'date_format:Y-m-d'],
            'end_date' => ['nullable', 'date_format:Y-m-d', 'after_or_equal:start_date'],
            'location' => ['nullable', 'string', 'max:150'],
            'department_id' => ['nullable', 'integer'],
        ]);

        $this->checkDepartment($data['department_id'] ?? null, $request->user());

        try {
            $event = Event::create([
                ...$data,
                'created_by' => $request->user()->id,
            ]);
        } catch (QueryException $e) {
            $this->integrityTo422($e);
        }

        return (new EventResource($event->fresh()))
            ->response()
            ->setStatusCode(201);
    }

    /** PUT with a partial body: only the fields sent are changed. */
    public function update(Request $request, int $eventId): EventResource
    {
        $data = $request->validate([
            'title' => ['sometimes', 'nullable', 'string', 'min:1', 'max:200'],
            'event_type' => ['sometimes', 'nullable', Rule::in(Event::TYPES)],
            'description' => ['sometimes', 'nullable', 'string'],
            'start_date' => ['sometimes', 'nullable', 'date_format:Y-m-d'],
            'end_date' => ['sometimes', 'nullable', 'date_format:Y-m-d'],
            'location' => ['sometimes', 'nullable', 'string', 'max:150'],
            'department_id' => ['sometimes', 'nullable', 'integer'],
        ]);

        $event = $this->find($eventId);

        $this->checkOwner($event, $request->user());

        foreach (['title', 'event_type', 'start_date'] as $field) {
            if (array_key_exists($field, $data) && $data[$field] === null) {
                abort(422, "$field cannot be null");
            }
        }

        if (array_key_exists('department_id', $data)) {
            $this->checkDepartment($data['department_id'], $request->user());
        }

        $event->fill($data);

        if ($event->end_date && $event->end_date->lt($event->start_date)) {
            abort(422, 'end_date cannot be before start_date');
        }

        try {
            $event->save();
        } catch (QueryException $e) {
            $this->integrityTo422($e);
        }

        return new EventResource($event->fresh());
    }

    public function destroy(Request $request, int $eventId): Response
    {
        $event = $this->find($eventId);

        $this->checkOwner($event, $request->user());

        $event->delete();

        return response()->noContent();
    }

    private function find(int $eventId): Event
    {
        return Event::find($eventId) ?? abort(404, 'Event not found');
    }

    /** Coordinator's department or Admin. Null department = university-wide = Admin only. */
    private function checkDepartment(?int $departmentId, User $user): void
    {
        if ($departmentId !== null && Department::find($departmentId) === null) {
            abort(404, 'Department not found');
        }

        if (! Roles::canOperateDepartment($user, $departmentId)) {
            abort(403, self::OWN_DEPARTMENT);
        }
    }

    /** The event as it is now belongs to the user's department, or user is Admin. */
    private function checkOwner(Event $event, User $user): void
    {
        if (! Roles::canOperateDepartment($user, $event->department_id)) {
            abort(403, self::OWN_DEPARTMENT);
        }
    }

    private function integrityTo422(QueryException $e): never
    {
        if ((string) $e->getCode() === '23000') {
            abort(422, self::DB_CONSTRAINT);
        }

        throw $e;
    }

    /** "2026-10" -> ["2026-10-01", "2026-10-31"] */
    private function monthRange(string $month): array
    {
        $parts = explode('-', $month);

        if (
            count($parts) === 2
            && preg_match('/^\s*\d+\s*$/', $parts[0])
            && preg_match('/^\s*\d+\s*$/', $parts[1])
        ) {
            [$year, $mon] = [(int) $parts[0], (int) $parts[1]];

            if ($year >= 1 && $year <= 9999 && checkdate($mon, 1, $year)) {
                $first = Carbon::createFromDate($year, $mon, 1);

                return [
                    $first->toDateString(),
                    $first->endOfMonth()->toDateString(),
                ];
            }
        }

        abort(422, 'month must look like 2026-10');
    }
}
