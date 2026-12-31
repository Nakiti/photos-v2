# Moderation

App Store Review Guideline 1.2 requires apps with user-generated content to let
people report content and block users, and requires the developer to act on
reports. Apple expects a response **within 24 hours**: remove the offending content
and eject the user who posted it. There is no admin UI; use the script below.

## Noticing a report

Each new report is logged by the backend at `warn` level with `module: "reports"`
and the message `report created`. The line holds ids and the reason category only;
what the reporter wrote is in the database, never in the logs.

Nothing sends you a message by itself. Before launch, set up an alert on that log
line (for example a CloudWatch metric filter), and run `list` at least daily.

## Handling reports

Run from `backend/`, with the environment (`DATABASE_URL`, `REDIS_URL`, AWS and so
on) of the system you are moderating. It acts on whatever that environment points to.

```bash
npx tsx scripts/reports.ts list                       # open reports, oldest first
npx tsx scripts/reports.ts remove-photo <reportId>    # delete the reported photo
npx tsx scripts/reports.ts status <reportId> <status> # REVIEWED, ACTIONED or DISMISSED
```

- `list` prints private text written by users. Don't paste it into public places.
- `remove-photo` deletes the photo the same way the gallery's owner would: it
  disappears for everyone and its files are removed from S3 by the running worker.
  It marks every open report on that photo `ACTIONED`. Phones showing the gallery
  drop the photo at their next sync, not instantly.
- `REVIEWED` means looked at, `ACTIONED` means something was done, `DISMISSED`
  means no rule was broken. Any of them closes the report, after which the same
  person can report the same target again.

The script can't remove a user or a whole gallery. Until it can, that has to be done
by hand in the database, so decide in advance who may do it.

## What is stored

`Report` holds plain ids, not foreign keys, so a report outlives the photo, user or
gallery it is about. One person can have one open report per target, and can send
20 reports an hour.

## What blocking does

- Neither person finds the other in user search, and neither gets push or in-app
  notifications caused by the other.
- The blocked person can't add the blocker to a gallery or group.
- The blocker no longer sees the blocked person's photos. The app hides them, using
  the block list it keeps on the device. Photos sync through a change cursor, so if
  the server left them out, the cursor would move past them and an unblock would not
  bring them back.
- Both stay in galleries they share, and the blocked person still sees the blocker's
  photos there. An owner or admin can remove a member.
