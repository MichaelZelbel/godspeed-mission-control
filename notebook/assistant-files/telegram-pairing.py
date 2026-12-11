import contextlib
import json
import sys

# Telegram by QR code: one thin helper over Hermes' own managed-bot onboarding
# (hermes_cli/telegram_managed_bot.py, Hermes 1.0). The notebook runs it with the Python Hermes
# runs on (core/runtime.mjs, hermesPython) and names Hermes' own folder as the first argument,
# the way assistant-files/chat-options.py is run. It never re-implements the onboarding service's
# protocol, and it prints exactly one JSON line:
#
#   telegram-pairing.py <hermes folder> create
#       {"pairing_id","poll_token","deep_link","qr_payload","expires_at"} or {"error"}
#   telegram-pairing.py <hermes folder> poll <pairing_id> <poll_token | ->
#       {"ready":false} or {"ready":true,"token","bot_username","owner_user_id"}
#       (a "-" poll token is read from standard input, so it never shows in a process list)
#   telegram-pairing.py <hermes folder> terminal
#       Hermes' own auto_setup_telegram_bot_result(): its QR code and progress go to standard
#       error (the person's screen), and the result is the one JSON line on standard output:
#       {"token","bot_username","owner_user_id"} or {"error"}
#
# The poll token and the bot token appear only in these lines, never in a log or a message.
if len(sys.argv) > 1 and sys.argv[1]:
    sys.path.insert(0, sys.argv[1])
try:
    import hermes_bootstrap  # noqa: F401
except Exception:
    pass


def emit(value):
    sys.stdout.write(json.dumps(value) + "\n")
    sys.stdout.flush()


def main(argv):
    command = argv[2] if len(argv) > 2 else ""
    try:
        from hermes_cli import telegram_managed_bot as managed
    except Exception:
        emit({"error": "Hermes' Telegram onboarding is not available"})
        return 0
    if command == "create":
        try:
            pairing = managed.create_pairing()
        except Exception:
            pairing = None
        if not pairing:
            emit({"error": "The Telegram onboarding service could not be reached"})
            return 0
        emit({"pairing_id": pairing.pairing_id, "poll_token": pairing.poll_token, "deep_link": pairing.deep_link,
              "qr_payload": pairing.qr_payload, "expires_at": pairing.expires_at})
        return 0
    if command == "poll" and len(argv) > 4:
        pairing_id, poll_token = argv[3], argv[4]
        if poll_token == "-":
            poll_token = sys.stdin.readline().strip()
        # poll_pairing_result_once reads only the id and the poll token of a pairing.
        pairing = managed.TelegramPairing(pairing_id, poll_token, "", "", "")
        try:
            result = managed.poll_pairing_result_once(None, pairing)
        except Exception:
            result = None  # as Hermes' own loop: a failed attempt is "not ready yet"
        if not result:
            emit({"ready": False})
        else:
            emit({"ready": True, "token": result.token, "bot_username": result.bot_username,
                  "owner_user_id": result.owner_user_id})
        return 0
    if command == "terminal":
        try:
            with contextlib.redirect_stdout(sys.stderr):
                result = managed.auto_setup_telegram_bot_result()
        except Exception:
            result = None
        if not result:
            emit({"error": "No bot was made"})
        else:
            emit({"token": result.token, "bot_username": result.bot_username, "owner_user_id": result.owner_user_id})
        return 0
    emit({"error": "usage: telegram-pairing.py <hermes folder> create | poll <id> <token|-> | terminal"})
    return 2


sys.exit(main(sys.argv))
