# Proofroom

Proofroom is a local dashboard for auditing websites, reviewing individual design recommendations, and implementing approved changes in an isolated Git checkout.

## Run Proofroom on your device

After cloning, install Node 22.13 or later and Git. In the project folder run `npm ci`, `npx playwright install chromium`, `npm run build`, and `npm start`. Open **http://127.0.0.1:4317** on that device. Windows also has **Open Proofroom.cmd**. Development uses `npm run dev`.

Choose **Connect LLM**, install one of the listed CLIs and sign in on the computer running Proofroom. **Test and connect** checks whether the provider can identify a generated image and return structured data. The dialog links to each provider’s installation guide. Restart Proofroom if installing a CLI changes your PATH.

| Provider | Terminal sign-in |
| --- | --- |
| [Codex](https://developers.openai.com/codex/cli/) | `codex login` |
| [Claude Code](https://code.claude.com/docs/en/setup) | `claude auth login` |
| [Antigravity CLI](https://antigravity.google/docs/cli/) | `agy acp --login` |

Use the current native CLI release. Each clone keeps its chosen provider and verification time in its local, Git-ignored `.proofroom` database. Credentials stay with the provider CLI. Changing the connection applies to new reviews. Existing reviews use their originally assigned provider, including Codex for reviews created before provider selection was added.

## Review a site

1. Select **New review** and paste either the site's preview URL or its GitHub repository URL. A preview can be audited directly. A repository review checks out its default branch and starts a local preview. Plain HTML, Vite and Next.js projects with standard entry points have built-in preview support.
2. Choose **Analysis & recommendations** (the default) or **Full implementation**. Proofroom opens visitor-facing pages in a browser and captures desktop and mobile views. New reviews audit the main navigation destinations first, including Home. For a dropdown without a landing page, its overview or first linked page gets an early slot. Each discovered URL stays in Coverage. Routes with the same role and matching content, controls, desktop and mobile visual evidence can share an audit. The auditor ties each finding to a visible element, its effect on a visitor, a suggested change, and an observable acceptance check.
3. Open **Review concepts** during the audit. Up to three audit or concept jobs share the worker. Once a high-impact finding is available, one slot can prepare a concept while the other slots continue auditing. Up to three early concepts count toward five automatic concepts for the review. The remaining slots go to the strongest available findings once the audit finishes. Shared component findings list the affected routes. Use **Render concept** for any other finding. Compare the current site with the proposed layout on desktop and mobile. Each concept is a responsive prototype rendered to images in Chromium. The designer uses the affected section, its real content and relevant visual references to explore hierarchy and mobile layout. A second model pass inspects the rendered images and can send a weak candidate back for a revision. **Approve direction** accepts the change and its success criterion. **Redesign** requests another rendered option for that item. **Keep current** keeps the existing design.
4. Analysis mode ends with the visual report. You can revisit individual decisions or ask for another direction in that report.
5. In full mode, once the audit is complete, use the implementation button to submit the concepts you explicitly approved. Other findings remain in the report and can be rendered later. The worker implements the approved outcomes with the site's own components, typography, spacing and responsive behavior. The render illustrates the idea. Keeping every item ends the review. If you started with a preview, the dashboard requests its GitHub repository when there are approved changes. If preview and source differ, you can retain the supplied baseline or review new recommendations against the local site.
6. Independent QA runs browser checks, axe, keyboard/reflow checks, approved journeys and available project checks. It can return failures attributable to an approved item for up to three repair rounds. Unrelated failures and coverage gaps remain visible and can keep the result incomplete.
7. Inspect the reviewed preview and diff. A passing full implementation offers **Push to new branch**, with a separate confirmation of the destination, reviewed revision and branch. Publishing creates `redesign/<run-id>`. Previously saved reviews retain their original workflow.

## Coverage and evidence

For new reviews, discovery follows the rendered site's links and sitemap. Machine-facing instructions and source documents are excluded. Inaccessible pages and partial captures appear as coverage gaps. The crawler reports a gap after 1,000 link-generated variants in a URL family and role. Sitemap files above 50 MiB or nested more than 16 levels also produce named gaps.

Each review stores its state, visual evidence, proposals and worker checkpoints under `.proofroom`. Set `PROOFROOM_DATA` or `PROOFROOM_PORT` before launch to use a different data folder or port. Closing the browser tab leaves the worker running. Restarting the app resumes interrupted work.

The selected CLI uses its configured account for model processing. The auditor and designer work from rendered browser evidence. In full mode the implementer reads relevant source files after approval. Independent QA checks the implemented site against the agreed outcomes, responsive behavior, and accessibility. The reviewer can retrieve Vercel's Web Interface Guidelines. The optional Mobbin connector is available with Codex.

## Learning from your decisions

Approve direction, Redesign and Keep current record your assessment of that particular proposal. Add an optional decision note to say why. Proofroom gives the designer up to four related decisions from the same project when preparing the next recommendation, including a revision. For a different project it can use notes you explicitly shared and counts for a design technique seen on at least two other projects with a matching finding type and viewport. Shared technique counts contain no project copy, URLs or screenshots. Existing saved approvals and keeps can inform the same project. Pending proposals contribute no feedback.

Open **Design memory** to inspect saved decisions, compare the outcomes of the latest and previous groups of 20 decided versions, or forget an entry. This memory lives in the local Proofroom database. Relevant examples are sent to your selected model provider when generating a new recommendation. Each new recommendation still needs its own evidence, content check and approval. The Evidence and acceptance check panel shows whether the designer received past feedback.

## Design guidance

A redesign keeps the original section’s wording, values, images and captions on desktop and mobile. It can change their arrangement, spacing and visual emphasis. The visual reviewer checks each proposed direction against the original. Removing a poorly implemented button or link is the only content exception. The recommendation names the control and explains the observed problem before approval. Removing a link from an image or a passage of text keeps the image or passage in the redesigned section.

Ordinary reviews also examine alignment, spacing, grouping, clipping and reading order. The auditor checks the screenshots against visible element bounds in CSS pixels at each viewport. Findings identify the elements involved and how their relationship affects a visitor's task. A mobile-only finding opens on its mobile capture.

For a targeted fix, the designer prepares one responsive concept. When there are two materially different ways to address the finding, or you choose **Explore layout**, the designer renders two compositions for the same content. An independent critic checks the desktop and mobile renders and can request one refinement. If the revised concept still needs work, the finding stays available to retry and another candidate can fill the automatic slot. **Compare the two design directions** shows the alternatives, the proposed direction and why it was chosen. You can use the other concept as a revision brief. Only the individually approved proposal and its visitor outcome proceed to implementation in full mode.

On Slopstrap and other self-described design anti-pattern galleries, the auditor studies individual live examples. **Detected patterns** shows the captured panel, the visible signal, when it can cause trouble in a product, a practical alternative and a legitimate use. Two component alternatives get initial renders, prioritizing layout patterns such as accent rails and repeated cards. **Preview alternative** opens an individual recommendation for any other captured pattern. Each comparison uses the specimen's own desktop and mobile container widths. Ordinary site reviews use the same recognition guidance against the site's actual tasks and content.

**Explore layout** adds a separate concept for a reviewed page. Describe a section or leave the brief open for the designer. A previous recommendation can stay approved or kept while the new layout awaits its own decision.

Proofroom bundles pinned Markdown guidance from [Taste Skill](https://github.com/Leonxlnx/taste-skill/tree/952435f63acece7d2fcb4b4d3c1786c1c43603e0/skills/taste-skill) and [Impeccable](https://github.com/pbakaus/impeccable/tree/fd00b34ef636a3b69b82e500b18370664dc9274e/.agents/skills/impeccable). The designer reads selected sections on composition, typography and visual emphasis. The visual critic gets guidance on craft and cognitive load. Both run within Proofroom's browser-rendered review process. Each package's license and applicable notices are included under `skills/`.

The recommendation card shows the reason for the visual direction and links to the Awwwards or Framer examples used for it. Proofroom matches reviewed examples to the task, checks their publisher pages, and can find a specific site through a public Framer Gallery category. The reference identifies a layout idea the designer can adapt. The implementer receives the approved outcome and visual direction and uses the site's own components to build it.

## Verification

Run `npm test` for workflow, recommendation approval, browser, and Git adapter tests. Run `npm run build` for a production compilation. The automated publish tests use disposable local Git destinations.
