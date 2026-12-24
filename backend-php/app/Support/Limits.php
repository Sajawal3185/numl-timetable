<?php

namespace App\Support;

/**
 * The largest room and the largest section at NUML: 60 seats, 60 students.
 * Every place that takes a room's capacity or a section's student count
 * (the API, the department uploads, rooms:capacities) refuses more.
 * The frontend has the same number in tt-config.js (MAX_SEATS): keep both in step.
 */
final class Limits
{
    public const MAX_SEATS = 60;
}
