<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Requests\DecideTeacherExemptionRequest;
use App\Http\Requests\StoreTeacherExemptionRequest;
use App\Http\Resources\TeacherExemptionRequestResource;
use App\Services\TeacherExemptionService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;

class TeacherExemptionRequestController extends Controller
{
    /**
     * Teacher asks to move one of their classes to another day and time.
     */
    public function store(
        StoreTeacherExemptionRequest $request
    ): JsonResponse {
        $validated = $request->validated();

        $exemptionRequest = TeacherExemptionService::create(
            $request->user(),
            (int) $validated['timetable_entry_id'],
            $validated['suggested_day'],
            $validated['suggested_start'],
            $validated['suggested_end'],
            $validated['reason']
        );

        return (new TeacherExemptionRequestResource($exemptionRequest))
            ->response()
            ->setStatusCode(201);
    }

    /**
     * Display requests according to the logged-in user's role.
     */
    public function index(
        Request $request
    ): AnonymousResourceCollection {
        return TeacherExemptionRequestResource::collection(
            TeacherExemptionService::listFor($request->user())
        );
    }

    /**
     * Accept a pending request: the class moves.
     */
    public function approve(
        DecideTeacherExemptionRequest $request,
        int $requestId
    ): TeacherExemptionRequestResource {
        return new TeacherExemptionRequestResource(
            TeacherExemptionService::approve(
                $requestId,
                $request->user(),
                $request->note(),
                $request->roomId()
            )
        );
    }

    /**
     * Reject a pending request, with a note.
     */
    public function reject(
        DecideTeacherExemptionRequest $request,
        int $requestId
    ): TeacherExemptionRequestResource {
        return new TeacherExemptionRequestResource(
            TeacherExemptionService::reject(
                $requestId,
                $request->user(),
                $request->requiredNote()
            )
        );
    }
}
