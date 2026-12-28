# Clay deep research run

Clay's free plan has no API, so this step runs by hand inside Clay, not live on the page.

| Step | What was done |
|---|---|
| 1 | Took the 9 companies from two LeadPilot test searches (4 from the B2C Apify lane, 5 from the B2B Apollo lane). Companies only, no personal details. |
| 2 | Imported them into a Clay table as a CSV. |
| 3 | Added one "Use AI" column with the Web research (Claygent) use case. It reads each company's website and public pages. |
| 4 | Asked for three fields: what the company does, why it fits the sender (a demo restaurant for B2C rows, a demo payroll software for B2B rows), and a personal opening line based only on facts it could verify. |
| 5 | Ran it on all 9 rows. It used about 2.4 of the 1,000 trial credits. |
| 6 | Saved the results as `clay-research.csv`, which the live page shows in its Clay section. |

The two senders are invented demo businesses: "Spice Garden Family Restaurant" and "Brightwave Payroll".
