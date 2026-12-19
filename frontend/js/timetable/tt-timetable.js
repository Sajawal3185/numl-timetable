
/* ==========================================================================
   tt-timetable.js - timetable.html (teacher, hod, coordinator).

   Teacher, HOD and Coordinator can view their own linked timetable.

   GET /api/timetable?teacher_id=<linked teacher id>
   GET /api/makeup?teacher_id=<linked teacher id>

   Makeup classes appear in the same weekly timetable.

   The teacher_id comes from /api/auth/me.
   If the account is not linked to a teacher record, no timetable is shown.
   ========================================================================== */

(async function () {
  "use strict";

  const me = await TT.init({
    allowed: ["teacher", "hod", "coordinator"]
  });

  if (!me) return;

  const summary = document.getElementById("ttSummary");
  const msg = document.getElementById("ttMsg");
  const week = document.getElementById("ttWeek");

  const filterKey = "teacher_id";
  const filterValue = me.teacher_id;

  /* Show a message if the account has no linked teacher record. */
  async function unlinkedText() {
    if (me.role !== "teacher") {
      return "Your account is not linked to a teacher record yet. " +
        TT.unlinkedHelp(me);
    }

    let deptName = null;

    if (me.department_id != null) {
      try {
        const depts = await window.TTApi.request(
          "GET",
          "/api/departments"
        );

        const department = depts.find(
          (d) => d.id === me.department_id
        );

        if (department) {
          deptName = department.name;
        }
      } catch (err) {
        // The message can still be displayed without the department name.
      }
    }

    if (me.department_id == null) {
      return "Your account is ready, but it has no department yet, " +
        "so nobody can link it to your classes. " +
        "Ask an admin to put you in your department.";
    }

    return "Your account is ready, but it is not linked to your classes yet. " +
      "You are in " + (deptName || "your department") +
      ": its coordinator links you on their Department page (Staff), " +
      "and then your week shows here. Wrong department? Ask an admin to move you.";
  }

  if (filterValue == null) {
    summary.textContent = "No timetable to show yet.";

    TT.showMsg(
      msg,
      await unlinkedText(),
      me.role === "teacher" ? "" : "error"
    );

    return;
  }

  let entries;
  let makeups;
  let names;

  /* Load weekly timetable, makeup classes and display names. */
  try {
    [entries, makeups, names] = await Promise.all([
      window.TTApi.request(
        "GET",
        "/api/timetable",
        {
          query: {
            [filterKey]: filterValue,
            limit: 2000
          }
        }
      ),

      window.TTApi.request(
        "GET",
        "/api/makeup",
        {
          query: {
            [filterKey]: filterValue
          }
        }
      ),

      TT.loadNames()
    ]);
  } catch (err) {
    summary.textContent = "Your timetable could not be loaded.";
    TT.showError(msg, err);
    return;
  }

  /* Build one card for each regular or makeup class. */
  function classCard(item, isMakeup) {
    const lines = [
      TT.el("span", {
        className: "tt-time",
        text:
          TT.hhmm(item.start_time) +
          " – " +
          TT.hhmm(item.end_time)
      }),

      TT.el("strong", {
        text: names.courseLabel(item.course_id)
      }),

      TT.el("span", {
        text: "Room: " + names.roomLabel(item.room_id)
      }),

      TT.el("span", {
        text: names.sectionLabel(item.section_id)
      })
    ];

    if (isMakeup) {
      lines.unshift(
        TT.el("span", {
          className: "tt-tag",
          text: "Makeup"
        })
      );

      if (item.class_date) {
        lines.push(
          TT.el("small", {
            text: "On " + item.class_date
          })
        );
      }

      if (item.reason) {
        lines.push(
          TT.el("small", {
            text: item.reason
          })
        );
      }
    }

    return TT.el(
      "article",
      {
        className:
          "tt-class" + (isMakeup ? " makeup" : "")
      },
      lines
    );
  }

  /* Combine regular classes and makeup classes. */
  const all = entries
    .map((entry) => ({
      item: entry,
      makeup: false
    }))
    .concat(
      makeups.map((makeup) => ({
        item: makeup,
        makeup: true
      }))
    )
    .sort((a, b) => TT.byDayTime(a.item, b.item));

  /* Render all days of the week. */
  TT.clear(week);

  TT.DAYS.forEach((day) => {
    const today = all.filter(
      (x) => x.item.day_of_week === day
    );

    const col = TT.el(
      "section",
      {
        className: "tt-day",
        attrs: {
          "aria-label": day
        }
      },
      [
        TT.el("h2", {
          text: day
        })
      ]
    );

    if (!today.length) {
      col.appendChild(
        TT.el("p", {
          className: "tt-free",
          text: "No classes"
        })
      );
    }

    today.forEach((x) => {
      col.appendChild(
        classCard(x.item, x.makeup)
      );
    });

    week.appendChild(col);
  });

  /* Update timetable summary. */
  const who = me.name;

  summary.textContent =
    who + ": " +
    entries.length + " weekly class" +
    (entries.length === 1 ? "" : "es") +
    (
      makeups.length
        ? " and " +
          makeups.length + " makeup class" +
          (makeups.length === 1 ? "" : "es")
        : ""
    ) +
    ".";

})();
