<?php

namespace App\Http\Controllers\Api;

use App\Exceptions\ApiException;
use App\Http\Controllers\Controller;
use App\Http\Requests\DecideSwapRequest;
use App\Http\Requests\StoreSwapRequest;
use App\Http\Resources\SwapRequestResource;
use App\Models\TimetableEntry;
use App\Services\ConflictChecker;
use App\Services\SwapService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;

/**
 * Swap requests (backend/app/routers/swaps.py). A teacher, HOD or coordinator
 * asks to trade the time of one of their classes with another class; the other
 * class's teacher accepts or declines; the coordinator (the HOD for a swap the
 * coordinator is part of, an admin for any) approves or rejects. The rules
 * live in SwapService.
 */
class SwapController extends Controller
{
    /** Teaching roles. A hard clash is refused now (409 with the list), not left for the approver. */
    public function store(StoreSwapRequest $request): JsonResponse
    {
        ['entry_id' => $entryId, 'target_entry_id' => $targetId] = $request->validated();
        if ((int) $entryId === (int) $targetId) {
            abort(400, 'A class cannot be swapped with itself');
        }
        $entry = TimetableEntry::find($entryId);
        $target = TimetableEntry::find($targetId);
        if ($entry === null || $target === null) {
            abort(404, 'Timetable entry not found');
        }
        if (! SwapService::canRequest($request->user(), $entry)) {
            abort(403, 'You can only request swaps for your own classes');
        }

        $conflicts = SwapService::previewConflicts($entry, $target);
        if ($hard = ConflictChecker::hard($conflicts)) {
            throw new ApiException(409, ['message' => SwapService::CONFLICT_MESSAGE, 'conflicts' => $hard]);
        }
        $warnings = array_values(array_filter($conflicts, fn ($c) => $c['severity'] !== 'hard'));

        $swap = SwapService::create((int) $entryId, (int) $targetId, $request->validated('reason'));

        return (new SwapRequestResource($swap))->withWarnings($warnings)->response()->setStatusCode(201);
    }

    /** ?scope=mine|to_me|to_decide (SwapService::listFor). */
    public function index(Request $request): AnonymousResourceCollection
    {
        $scope = $request->validate(['scope' => ['nullable', 'in:mine,to_me,to_decide']])['scope'] ?? null;

        return SwapRequestResource::collection(SwapService::listFor($request->user(), $scope));
    }

    /** The other class's teacher. */
    public function accept(Request $request, int $swapId): SwapRequestResource
    {
        return new SwapRequestResource(SwapService::accept($swapId, $request->user()));
    }

    /** The other class's teacher; an optional note goes to the requester. */
    public function decline(Request $request, int $swapId): SwapRequestResource
    {
        $note = $request->validate(['note' => ['nullable', 'string', 'max:5000']])['note'] ?? null;
        $note = $note === null || trim($note) === '' ? null : trim($note);

        return new SwapRequestResource(SwapService::decline($swapId, $request->user(), $note));
    }

    public function approve(DecideSwapRequest $request, int $swapId): SwapRequestResource
    {
        return new SwapRequestResource(SwapService::approve($swapId, $request->user(), $request->note()));
    }

    public function reject(DecideSwapRequest $request, int $swapId): SwapRequestResource
    {
        return new SwapRequestResource(SwapService::reject($swapId, $request->user(), $request->note()));
    }

    /** The requester, while it is still pending. */
    public function cancel(Request $request, int $swapId): SwapRequestResource
    {
        return new SwapRequestResource(SwapService::cancel($swapId, $request->user()));
    }
}
