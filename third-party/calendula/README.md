# Calendula

The morning brief reads calendars by their secret link with [Calendula](https://github.com/pimalaya/calendula)
1.0.0, a free command-line calendar program by the Pimalaya project (the makers of Himalaya),
dual-licensed MIT or Apache-2.0 (both texts here, copied from the v1.0.0 release tag).

The kit does not include the program itself. `tools/calendula.js` downloads the official release
archive for the computer it runs on, refuses it unless its SHA-256 matches `tools/calendula.json`,
and keeps it in `~/.godspeed/calendar/bin/`, away from any Calendula you installed yourself. Godspeed
uses it only to read the calendar files it downloaded into `~/.godspeed/calendar/vdir/`; it never
writes to a calendar.
