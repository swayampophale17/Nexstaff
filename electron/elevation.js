// Pure helpers for the "installer left NexStaff running elevated" problem.
export const FROM_INSTALLER_ARG = '--from-installer';

/** `whoami /groups` output lists S-1-16-12288 (High Mandatory Level) only for an elevated process. */
export function isElevatedFromWhoami(text) {
  return /S-1-16-12288\b/.test(String(text || ''));
}

/** Relaunch de-elevated only for an elevated process started by the installer (the relaunch lacks the flag: no loop). */
export function shouldRelaunchDeElevated({ elevated, argv }) {
  return Boolean(elevated) && Array.isArray(argv) && argv.includes(FROM_INSTALLER_ARG);
}
