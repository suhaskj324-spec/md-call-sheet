# Maryland Call Sheet

A shared call list of Maryland restaurants with no website listed. Your team signs in with one password, works through the list, and holds the circle on a card to mark a call done. Check-offs show up for everyone within a few seconds.

## Set up on Vercel (one time)

1. **Import the project.** In Vercel, choose **Add New → Project**, pick this GitHub repository, and click **Deploy**. Leave every build setting as it is. The first deploy will show a "storage isn't connected" message; that's expected until the next two steps are done.
2. **Add storage.** In the project, open the **Storage** tab, choose **Upstash for Redis** (free plan is enough), create it, and connect it to this project. Vercel adds the connection settings for you.
3. **Set the team password.** Open **Settings → Environment Variables** and add `TEAM_PASSWORD` with the password your team will use. Save.
4. **Redeploy.** Open **Deployments**, click the menu on the latest one, and choose **Redeploy**.

The first time anyone signs in, the 2,006 restaurants from the Claude version are loaded automatically.

## Everyday use

- **Sync now** asks OpenStreetMap for new restaurants, one region at a time. It also runs by itself once a day (early morning). **Pause sync** turns both off for everyone.
- **Import file** loads an Overpass Turbo export (raw OSM data or GeoJSON). Importing never removes restaurants or brings back ones already called.
- To lock everyone out, change `TEAM_PASSWORD` and redeploy. Everyone has to sign in again with the new password.

## Notes

- Vercel's free Hobby plan is for personal, non-commercial use. If this supports a business, Vercel expects the Pro plan.
- Restaurant data © OpenStreetMap contributors, under the Open Database License. Keep the credit on the page.
- The public OpenStreetMap servers ask heavy users to stay under about 10,000 requests a day. A full sync is 48 requests.

## Files

- `public/` is the page (`index.html`, `style.css`, `app.js`, and `fx.js` for the liquid background).
- `api/` holds the server routes: sign-in, the shared list, check-offs, sync, import and the daily update.
- `data/seed.js` is the restaurant list moved over from the Claude version.

## Business leads

A second list behind the same team-password gate: 278 verified Maryland businesses (non-restaurant) with no professional website, ranked by lead score. Switch between **Restaurants** and **Business leads** at the top of the window; the restaurant list is unchanged.

- The data lives in `data/leads.js` (static, generated from the lead-research database). The list is grouped into type tabs (All, Home Services, Auto & Transport, Health & Beauty, Food, Retail & Boutiques, Pets, Professional Services, Other) by keyword rules on the category in `public/app.js` (`LEAD_TYPE_RULES`), and can be filtered by search, category, county, website status and sort.
- Check-offs are stored separately in Redis under the `cs:leads:done` hash (`api/leads.js` / `api/leads-done.js`) and never touch restaurant data.
- A "Search progress" section at the bottom of the leads view shows how the list was built and what still needs research.

## Website Auditor (`/auditor`)

An auditing and lead-research dashboard behind the same team password. It discovers Maryland businesses, opens each website in a real browser (desktop and phone), scores it, and syncs qualified businesses into the Call Sheet. It never sends emails or places calls.

**What it adds to the Call Sheet (additive only):**
- A **Website leads** tab, stored in Redis `cs:wleads` (check-offs in `cs:wleads:done`, notes and history kept on each lead).
- An audit badge on existing Business leads that match an audited business (`cs:audit:link`). The static lead file, restaurant tiles and existing check-offs are never rewritten.
- Duplicate detection against restaurants, Business leads and Website leads by phone, website domain, and name plus address or city.

**Environment variables** (Vercel → Settings → Environment Variables, then redeploy):

| Variable | Needed? | What for |
|---|---|---|
| `BROWSERLESS_TOKEN` | **Required for website visits** | Hosted Chromium (free plan at browserless.io). Runs the screenshots, layout, mobile, link and form checks. |
| `GOOGLE_PAGESPEED_API_KEY` | Recommended | Lighthouse performance, SEO and accessibility scores. The keyless quota is shared and often used up. |
| `GOOGLE_PLACES_API_KEY` | Optional | Better discovery with ratings and review counts. Without it, discovery uses OpenStreetMap. |
| `ANTHROPIC_API_KEY` | Optional | Not needed. If set, an AI screenshot review is blended into the visual score. |

**Scoring.** Website score: Visual Design 20%, User Experience 20%, Mobile 20%, Performance 15%, Business Functionality 15%, SEO 10%. Every deduction comes from something measured on the rendered page and is listed as evidence in the report. The visual score is rule-based: text contrast, color and font consistency, type hierarchy, layout width, image sharpness, imagery and obsolete-technology markers. Cold-call openers, the voicemail script and the email draft are built from each site's real findings.

**Batches.** Jobs live in Redis and move forward one website at a time while the dashboard is open. A daily cron (`/api/auditor?a=cron`) continues anything left over, and a job resumes where it stopped. The auditor respects robots.txt, checks only a few links per site with pauses between requests, and skips chains and franchises.

Code: `api/auditor.js` (single route) and `lib/auditor/*` (discovery, verify, browser, pagespeed, scoring, matching, sync, jobs, audit).
