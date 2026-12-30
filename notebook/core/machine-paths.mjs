// The paths of this machine in a sentence a person reads: a Windows path, a network one, or one under a
// folder every Unix has. Three places had this list, each a little different, so a notice about a backup
// could still show a path under /etc or /dev/shm.
const PATHS=/(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s'"]*|\\\\[^\s'"]+|(?<![\w.])\/(?:home|opt|root|var|tmp|Users|srv|data|mnt|media|etc|dev|run|usr|private)\/[^\s'"]*/g;
export const withoutMachinePaths=(text,put='[folder]')=>String(text).replace(PATHS,put);
