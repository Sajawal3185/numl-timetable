
/* ==========================================================================
   tt-profile.js - Teacher Profile Management

   Features:
   1. Load teacher profile.
   2. Display personal information.
   3. Update teacher name.
   4. Change password.
   5. Require login again after password change.
   ========================================================================== */

(async function () {
  "use strict";

  const me = await TT.init({ allowed: ["teacher"] });

  if (!me) return;

  const $ = (id) => document.getElementById(id);

  // Profile elements
  const profileForm = $("profileForm");
  const passwordForm = $("passwordForm");

  const nameInput = $("profileName");
  const emailInput = $("profileEmail");
  const identifierInput = $("profileIdentifier");
  const roleInput = $("profileRole");
  const departmentInput = $("profileDepartment");
  const teacherIdInput = $("profileTeacherId");

  const avatar = $("profileAvatar");
  const overviewName = $("overviewName");
  const overviewEmail = $("overviewEmail");
  const overviewRole = $("overviewRole");

  const profileMsg = $("profileMsg");
  const passwordMsg = $("passwordMsg");

  const saveProfileBtn = $("saveProfileBtn");
  const changePasswordBtn = $("changePasswordBtn");
  const loginAgainBtn = $("loginAgainBtn");

  const currentPasswordInput = $("currentPassword");
  const newPasswordInput = $("newPassword");
  const confirmPasswordInput = $("confirmPassword");

  let originalName = "";

  // Extract profile from API response
  function getProfileObject(response) {
    if (response && response.profile) {
      return response.profile;
    }

    if (response && response.data) {
      return response.data;
    }

    return response;
  }

  // Handle unavailable values
  function displayValue(value) {
    if (value === null || value === undefined || value === "") {
      return "Not available";
    }

    return String(value);
  }

  // Generate profile initials
  function getInitials(name) {
    const words = String(name || "Teacher")
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    if (!words.length) return "T";

    if (words.length === 1) {
      return words[0].substring(0, 2).toUpperCase();
    }

    return (
      words[0][0] + words[words.length - 1][0]
    ).toUpperCase();
  }

  // Update overview card
  function updateOverview(profile) {
    const name = profile.name || "Teacher";
    const email = profile.email || "Email not available";
    const role = profile.role || "teacher";

    overviewName.textContent = name;
    overviewEmail.textContent = email;

    overviewRole.textContent =
      role.charAt(0).toUpperCase() + role.slice(1);

    avatar.textContent = getInitials(name);
  }

  // Fill profile fields
  function fillProfile(profile) {
    originalName = profile.name || "";

    nameInput.value = originalName;
    emailInput.value = displayValue(profile.email);
    identifierInput.value = displayValue(profile.identifier);
    roleInput.value = displayValue(profile.role);
    departmentInput.value = displayValue(profile.department_id);
    teacherIdInput.value = displayValue(profile.teacher_id);

    updateOverview(profile);
  }

  // Load profile from backend
  async function loadProfile() {
    try {
      TT.showMsg(profileMsg, "Loading your profile...");

      const response = await TTApi.request(
        "GET",
        "/api/teacher/profile"
      );

      const profile = getProfileObject(response);

      if (!profile || typeof profile !== "object") {
        throw new Error("Invalid profile response from server.");
      }

      fillProfile(profile);

      TT.showMsg(profileMsg, "");

    } catch (error) {
      TT.showError(profileMsg, error);
      saveProfileBtn.disabled = true;
    }
  }

  // Update profile name
  profileForm.addEventListener("submit", async function (event) {
    event.preventDefault();

    const name = nameInput.value.trim();

    if (!name) {
      TT.showMsg(
        profileMsg,
        "Please enter your full name.",
        "error"
      );
      return;
    }

    if (name.length > 100) {
      TT.showMsg(
        profileMsg,
        "Name cannot exceed 100 characters.",
        "error"
      );
      return;
    }

    if (name === originalName) {
      TT.showMsg(
        profileMsg,
        "No changes were made to your name.",
        "error"
      );
      return;
    }

    saveProfileBtn.disabled = true;

    TT.showMsg(
      profileMsg,
      "Updating your profile..."
    );

    try {
      const response = await TTApi.request(
        "PUT",
        "/api/teacher/profile",
        {
          body: {
            name: name
          }
        }
      );

      const profile = getProfileObject(response);

      originalName = profile.name || name;
      nameInput.value = originalName;

      updateOverview({
        name: originalName,
        email: emailInput.value,
        role: roleInput.value
      });

      TT.showMsg(
        profileMsg,
        response.message || "Profile updated successfully.",
        "ok"
      );

    } catch (error) {
      TT.showError(profileMsg, error);

    } finally {
      saveProfileBtn.disabled = false;
    }
  });

  // Change password
  passwordForm.addEventListener("submit", async function (event) {
    event.preventDefault();

    const currentPassword = currentPasswordInput.value;
    const newPassword = newPasswordInput.value;
    const confirmation = confirmPasswordInput.value;

    if (!currentPassword || !newPassword || !confirmation) {
      TT.showMsg(
        passwordMsg,
        "Please complete all password fields.",
        "error"
      );
      return;
    }

    if (newPassword.length < 8) {
      TT.showMsg(
        passwordMsg,
        "New password must contain at least 8 characters.",
        "error"
      );
      return;
    }

    if (new TextEncoder().encode(newPassword).length > 72) {
      TT.showMsg(
        passwordMsg,
        "New password exceeds the 72-byte limit.",
        "error"
      );
      return;
    }

    if (newPassword !== confirmation) {
      TT.showMsg(
        passwordMsg,
        "New password and confirmation do not match.",
        "error"
      );
      return;
    }

    if (newPassword === currentPassword) {
      TT.showMsg(
        passwordMsg,
        "New password must be different from the current password.",
        "error"
      );
      return;
    }

    changePasswordBtn.disabled = true;

    TT.showMsg(
      passwordMsg,
      "Updating password..."
    );

    try {
      const response = await TTApi.request(
        "POST",
        "/api/teacher/profile/password",
        {
          body: {
            current_password: currentPassword,
            new_password: newPassword,
            new_password_confirmation: confirmation
          }
        }
      );

      passwordForm.reset();

      TT.showMsg(
        passwordMsg,
        response.message ||
          "Password changed successfully. Please log in again.",
        "ok"
      );

      changePasswordBtn.hidden = true;
      loginAgainBtn.hidden = false;

    } catch (error) {
      TT.showError(passwordMsg, error);
      changePasswordBtn.disabled = false;
    }
  });

  // Continue to login after password change
  loginAgainBtn.addEventListener("click", function () {
    TTApi.goToLogin();
  });

  // Initial profile load
  await loadProfile();

})();
