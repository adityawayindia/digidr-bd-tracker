# Connecting the tracker to Google Sheets

The tracker reads and writes the Google Sheet through a small Apps Script web app. You set it up once (about 5 minutes).

1. Open the tracker Sheet. Go to **Extensions → Apps Script**.
2. Delete the placeholder code. Paste in the whole of [Code.gs](Code.gs) and save.
3. Optional: set `TEAM_KEY` at the top of the script to a shared password. Anyone using the app will need it.
4. In the function dropdown, pick **setup** and click **Run**. Approve the permissions when asked.
   - This creates the tabs `Doctors`, `Calls`, `Plan`, `Pitch`, `Onboarding`, `Objections`, `Wins`, `Insights`, `Activity`, `Users` and `Sessions`.
   - It also imports any existing Google Form responses.
5. Click **Deploy → New deployment**. Choose **Web app** and set:
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Click **Deploy** and copy the **Web app URL**. It ends in `/exec`.
7. In the tracker, set `API_URL` near the top of the script in `digidr-bd-tracker.html` to that URL (and `TEAM_KEY` if you set one).

## Managing who can sign in

Only people listed in the `Users` tab can use the tracker. Each BD sees only their own doctors, calls, plan and activity. To see everyone's data, open the Sheet itself.

- **Add a BD:** fill in `email`, `name` and `phone`, set `active` to `Y`, and and type their password (at least 6 characters) in the `password` column. The password stays visible in the Sheet, so only share the Sheet with admins. Send the BD their password privately.
- **Reset a password:** type a new one in the `password` cell.
- **Remove a BD:** set `active` to `N`. They're signed out on their next action.
- After 5 wrong passwords, that email is locked for 15 minutes.
- Don't edit the `Sessions` tab.

## Doctor Onboarding

Submitted forms go to the `Onboarding` tab. Profile photos are saved to a Drive folder called `DigiDr onboarding photos`, private to whoever deployed the script. The whole tracker, including the form, is the single file `digidr-bd-tracker.html`.

**Updating an existing setup:** paste the new `Code.gs`, run **setupOnboarding** once, then deploy a new version. It adds any new tabs and columns, asks for the Drive permission and adds the status dropdown. Don't run **setup** for this: it can bring back deleted form imports.

## Confirming onboardings

A doctor moves through these statuses: New, Contacted, Interested, Form submitted, Onboarded (or Not Interested). Submitting the Doctor Onboarding form sets **Form submitted**. BDs can't set **Onboarded**.

When DigiDr has completed a doctor's onboarding, open the `Doctors` tab and set that doctor's `status` to **Onboarded** from the dropdown. The Sheet fills in `onboardedOn` with today's date, and the doctor then counts towards that BD's weekly target of 3.

The `interestedOn`, `formOn` and `onboardedOn` columns are the dates the weekly report counts. Don't edit them.

## Learnings and the weekly report

When logging a call, a BD can record an objection, what worked, or an interesting insight. These go to the `Objections`, `Wins` and `Insights` tabs. The Weekly Report tab in the tracker adds them to the BD's report, with the week's numbers, and emails it to info@digidr.app.

**After editing Code.gs**, go to **Deploy → Manage deployments → Edit → Version: New version → Deploy**. This keeps the same URL.

The old Google Form is no longer used. You can unlink it from the Sheet once the import has run.
