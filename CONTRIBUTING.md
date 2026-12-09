# Contributing

```mermaid
flowchart LR
  I["📝 Issue"] --> B["🌿 Branch"] --> C["✏️ Change"] --> V["✅ Checks"] --> D["🔍 Draft PR"] --> R["🧠 Review"] --> M["🚀 Merge"]
  classDef blue fill:#dbeafe,stroke:#2563eb,color:#111827;
  classDef green fill:#dcfce7,stroke:#16a34a,color:#111827;
  class I,B blue;
  class C,V green;
  class D,R,M blue;
```

## Choose the right path

| Change | Start here | Required evidence |
| --- | --- | --- |
| Submit a startup | [`submit-startup` issue](https://github.com/Colorado-Startups/startup-leaderboard/issues/new?template=submit-startup.yml) | First-party website and press release URLs |
| Update a startup | [`update-startup` issue](https://github.com/Colorado-Startups/startup-leaderboard/issues/new?template=update-startup.yml) | First-party URL for each changed fact |
| Fix tooling or docs | Bug report or small branch | Failing output or a clear before-and-after table |
| Propose a rubric change | Issue first | Machine-readable impact and migration plan |

## Pull request checklist

| Check | Requirement |
| --- | --- |
| 🌿 Branch | Branch from current `origin/main` |
| ✍️ Commit | Sign off with `git commit -s` |
| 🤖 Agent help | Disclose AI agent help in the PR |
| 🔎 Facts | Update `sources` with every changed company fact |
| 🚫 Privacy | No contact data, raw financial submissions or rating submissions |
| ✅ Gates | All commands in `AGENTS.md` pass |
| 📦 Dist | `dist/startups.json` and `dist/stats.json` are current |

## Source ladder

| Best | Accepted | Not accepted |
| --- | --- | --- |
| Company website or company press release | Official SEC filings on `sec.gov`, including Form D and public company filings such as 10-K or S-1 for public Colorado honorees such as Venu Holding and Voyager Technologies; government press release; recognized press-release distribution page | Closed aggregators, profile databases, social-network pages, encyclopedias |

## Style

| Use | Avoid |
| --- | --- |
| Tables, diagrams, metrics and short sentences | Long prose blocks |
| Colorado | The two-letter postal abbreviation in prose |
| rate, rating, rater, nominate | election wording |
| ASCII punctuation | em dashes and en dashes |
