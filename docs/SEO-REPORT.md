# SEO report: skiledjob.com

January 1, 2027. Status: built and tested on this computer, **not published yet**.

No one can promise first place on Google. This work makes the site easy for Google to open, understand and list.

Note: the site is plain HTML pages with an Express server, not React + Vite. That is good for Google: the text is in the page before any script runs.

## What changed

| # | Request | Result |
|---|---|---|
| 1 | Keep the design | No page was restyled. One new footer link: "Jobs by city and state". New pages use the site's own header, footer, colors and cards. |
| 2 | Homepage | New title ("Find Real Jobs Near You: Local Jobs Hiring Now \| SkiledJob") and description. The main heading already said "Find real jobs near you", and the heading order was already right, so both stay. |
| 3 | Sitemap and robots.txt | The sitemap now adds the job pages by itself, with real update dates. robots.txt lets Google read the two public figures the home and category pages need; they were blocked before. |
| 4 | Main addresses and structured data | Every listed page names its main address. Added: website and company data (homepage), breadcrumbs (job pages), job data (single jobs posted by businesses). |
| 5 | Public job pages | Jobs posted here by a named business get their own page, title and description. See "Your decision" below. |
| 6 | Location pages | `/local-jobs`, one page per state, per city, and per kind of work in a city. All from real open jobs. |
| 7 | Google can read the site | All new pages are complete without scripts. |
| 8 | Speed and phones | See "Checks". |
| 9 | Social sharing | The new pages have a sharing title, text and picture. The information pages already had them. |
| 10 | Private pages | Dashboard, sign-in, search, profiles and member job pages now answer "do not list" in a way Google can see. Before, robots.txt blocked some of them, so Google could not see that answer. |
| 11 | Duplicates and broken links | www now moves to the main address. The copy at mesamuel.vercel.app tells Google not to list it. The "Caregivers" address, which only forwards to search, left the sitemap. |
| 12 | Search Console | Already done and verified on January 1, 2027. |

## Rules the job pages follow

- Only real, open jobs. A city needs at least 20 to get a page, so there are no near-empty pages.
- Never shown: jobs posted by families, hidden accounts, sample data, email addresses or phone numbers.
- Jobs collected from other sites show facts only (title, company, town, pay, hours, source). Their text and links stay for members.
- Jobs from sources that require a link back to their own page are left out.
- A closed job's page disappears and leaves the sitemap. City pages are refreshed about every hour or two when people visit; a page nobody opened for a while can show older jobs once (up to a day old).

## Checks

| Check | Result |
|---|---|
| Full test suite | 324 of 324 passed (46 files, 7 new tests) |
| Links | 656 addresses opened, none broken, no repeated titles or descriptions |
| Speed with 95,000 sample jobs | First load 0.8 s, then under 0.2 s |
| Lighthouse, phone, live homepage (before this change) | Speed 96, accessibility 100, SEO 100 |
| Lighthouse, phone, new city page (this computer) | Speed 94, accessibility 95 (link color darkened afterwards, not measured again) |
| Phone width 375 px | No sideways scrolling |

Not checked: the new pages with the live jobs, and Google's Rich Results test. Both need the pages to be live.

## What remains

1. **Your decision: single pages for collected jobs.** Almost all of the 95,724 open jobs are collected from other sites. They appear in the city lists but have no page of their own, because those sites may not allow full copies and Google can treat mass copies as spam.
2. **No single job page would show today.** The only job posted here by a business account has no business name. Each new job from a named business gets a page by itself.
3. **The human check** lets Google in, but people who arrive from Google must pass it first. Some will leave.
4. **Job categories page:** the description is squeezed on smaller computer windows (older problem).
5. **Links from other sites.** A new site needs them for searches like "jobs near me". Good sources: local business groups, schools, job centers and your own social pages. The social icons in the footer do not lead anywhere yet.
6. **Name:** the site is "SkiledJob" with one L. People who type "SkilledJob" may find other sites.
7. **Employers should know** that a job they post can now be seen by everyone. Consider one sentence about it in the Terms.

## After publishing

1. Open a few city pages and the sitemap on the live site.
2. Send the sitemap again in Search Console and run Google's Rich Results test.
3. Look at Search Console > Pages after one or two weeks.
