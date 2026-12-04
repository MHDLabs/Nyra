# Manual Telegram acceptance checklist

**Status: awaiting maintainer execution.** None of the checks below have been
run by an agent. The maintainer performs them from their own Telegram
account after merge + deploy, with the `GROQ_API_KEYS` and `ADMIN_IDS`
secrets set. Record the date, build/Worker version, and result for each
item; do not mark an item passed without observing it.

Prerequisites (owner steps, separate permissions):

- [ ] `GROQ_API_KEYS` secret set (`wrangler secret put GROQ_API_KEYS`).
- [ ] `ADMIN_IDS` secret set (`wrangler secret put ADMIN_IDS`).
- [ ] Branch merged and Worker deployed (separate permissions).
- [ ] `GET /status` shows: Secrets ok, `Central AI: Groq Qwen3.8 27B (fixed)`,
      `GROQ_API_KEYS configured`, Admin IDs configured.

## 1. Private chat

- [ ] `/start` completes onboarding; disclosure names the fixed Groq model.
- [ ] A short question gets a direct answer with no long artificial delay
      (fast path) and no duplicate reply.
- [ ] A follow-up in the same chat keeps context and ordering.
- [ ] `/models`, `/modelkey`, `/modelbase`, `/modeladd` reply that model
      selection is retired and store nothing.
- [ ] Sending an image (photo) gets a response (fixed-model vision input);
      if the model rejects the input, the error is a controlled message,
      not a crash or a silent drop.
- [ ] A question needing web search returns an answer grounded in search
      results (tool path via Queue).
- [ ] "Remember that I like X" then a later turn uses it; `/forget` removes it.

## 2. Group chat

- [ ] Mention/trigger reply in a group gets an answer; unrelated group
      chatter does not trigger the bot.
- [ ] Two messages sent quickly to the same group are answered in order,
      with no interleaved/duplicate replies.
- [ ] `/groupmemory` in the group itself replies that it is private-only.

## 3. Group memory (private flow, verified admin)

- [ ] As a group admin, `/groupmemory` in a private chat lists the group.
- [ ] Add a fact, then ask in the group: the fact influences the answer.
- [ ] Edit the fact; the new text is used, the old text is not.
- [ ] Delete the fact; it is no longer used.
- [ ] Clear all (with confirmation): entries and group summary are gone;
      a later group question does not resurrect them.
- [ ] As a non-admin (or after admin rights are removed), `/groupmemory`
      denies access to that group and reveals none of its memory.
- [ ] A second group's admin cannot see or edit the first group's memory.

## 4. Keys and rotation

- [ ] With two keys configured, sustained requests rotate across keys
      (observe via Groq dashboard usage, not via any exposed key material).
- [ ] With one deliberately invalid key first in the list, requests still
      succeed via the healthy key and the invalid key is quarantined
      (no repeated failures on every request).
- [ ] With all keys invalid, the user gets a controlled temporary-failure
      message, not a stack trace and not an infinite wait.

## 5. Tools and long jobs

- [ ] A multi-step question (search + follow-up) completes as one final
      answer; no duplicate tool side effects (e.g. no double `react`).
- [ ] While a long job runs, a second message in the same chat is handled
      without losing either message or duplicating the first answer.
- [ ] A progress message (if shown) is edited into the final answer,
      not followed by a second full answer.

## 6. Admin panel

- [ ] Login works; logout works; wrong password is rate-limited.
- [ ] Inbox lists private and group conversations; opening one shows
      read-only history with pagination.
- [ ] Direct send to one private user and to one group delivers, and the
      sent message appears in history without altering stored history.
- [ ] Broadcast: create a campaign to selected recipients, confirm the
      exact count, start it, and observe Sent/Failed/Skipped outcomes.
- [ ] Broadcast to a user who blocked the bot records Blocked and that
      user is excluded from the next campaign's audience.
- [ ] The panel UI has no Models, Maintenance, Users-detail, or
      failed-update sections; direct requests to
      `/admin-api/models`, `/admin-api/maintenance`, `/admin-api/users`,
      `/admin-api/users/<id>` (detail), and `/admin-api/failed-updates`
      return `403 forbidden_scope` when authenticated.

## 7. Blocked / removed-bot behaviour

- [ ] Blocking the bot then messaging produces no reply and no error spam.
- [ ] Removing the bot from a group stops group replies; re-adding restores
      them after the trigger conditions are met.

## 8. Regression

- [ ] `/status` and `/setup` still respond; webhook stays registered
      (`getWebhookInfo` shows the Worker URL, pending count sane).
- [ ] Existing personal memory, conversation history, and broadcast
      history from before the reset are intact (spot-check counts in the
      panel inbox vs. pre-deploy counts recorded by the owner).
