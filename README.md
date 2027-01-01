# scorm-exporter

Turns a folder of HTML, Markdown, slides, video and quizzes into a SCORM 1.2 zip that you can upload to Moodle or another LMS.

**Testing status:** checked with automated tests and in a browser with a mock SCORM API that follows Moodle 4.5's published rules. It has not been uploaded to a real LMS yet.

## Export a lesson

You need Node 22 or later. Set up once:

```sh
npm install
npm run build
```

Put the lesson in a folder with a `scorm.json` file, then run:

```sh
node dist/src/cli.js export path/to/lesson --out lesson.zip
node dist/src/cli.js validate lesson.zip
```

`npm run sample` exports [the sample lesson](examples/sample-lesson) to `out/sample-lesson.zip`. To try any zip in the mock LMS, run `npm run preview -- lesson.zip` and open http://localhost:4173.

## scorm.json

```json
{
  "identifier": "sample-water-cycle",
  "title": "The Water Cycle",
  "version": "1.0",
  "completion": "quiz",
  "masteryScore": 75,
  "pages": [
    { "title": "Introduction", "file": "notes/introduction.md" },
    { "title": "Diagram", "file": "slides" },
    { "title": "Quiz", "file": "quiz.json" }
  ]
}
```

| Setting | Meaning |
| --- | --- |
| `identifier` | Starts with a letter; letters, digits, `.`, `_`, `-`. Keep it the same when you update a lesson: Moodle deletes old tracking data if it changes. |
| `completion` | `quiz` (default): passed or failed by score. `viewed`: completed when every page is done. `launched`: completed when opened. |
| `masteryScore` | Percentage needed to pass. Required for `quiz`. |
| `pages` | Files to show in the built-in player. |
| `launch` | Your own HTML start page, instead of `pages`. |

Page types:

- **HTML** (`.html`), **PDF** and **images**: done when opened.
- **Markdown** (`.md`): converted to HTML.
- **Slides**: export them from PowerPoint as images into a folder and list the folder, or export one PDF. `.pptx` files cannot be shown in a browser.
- **Video** (`.mp4`, `.webm`): done when it plays to the end.
- **Quiz** (`.json`): see [the sample quiz](examples/sample-lesson/quiz.json). `answer` counts from 0; use a list for "choose all that apply". With several quizzes, the score is sent once all have been answered. The best try counts.

Every other file in the folder is packaged too, so remove anything private first.

### Using your own HTML page

With `launch`, the exporter adds the SCORM runtime to that page. Report results from your own script:

```js
LessonScorm.session.reportQuiz(85); // sends the score, and passed or failed
LessonScorm.session.complete();     // marks the lesson completed, with no score
```

`session.location`, `session.getSuspendData()` and `session.setSuspendData(text)` (up to 4096 characters) store progress. Keep the launch page open for the whole lesson, because leaving it ends the session. A page that already has its own SCORM code is left unchanged.

## Upload to Moodle

1. Turn editing on in the course, choose **Add an activity or resource**, then **SCORM package**.
2. Enter a name and upload the zip as it is. Do not unzip it.
3. Under **Grade**, set **Grading method** to **Highest grade** and **Maximum grade** to 100. For lessons without a quiz, use **Learning objects**.
4. Under **Attempts management**, set the number of attempts.
5. For activity completion, use **Require status** and tick **Passed** for quiz lessons, or **Completed** for the others.
6. Save, open the lesson as a test student, finish the quiz and check the activity's reports.

If no score arrives, an administrator can turn on **Activate API debug and tracing** in the SCORM package settings.

## Use it from code

```ts
import { exportLesson, exportLessonToFile, validatePackage } from "scorm-exporter";

const { zip, warnings } = await exportLesson("path/to/lesson"); // or pass a config as the second argument
const issues = validatePackage(zip);
```

## Limits

- Scores come from the student's browser, and the quiz answers are inside the package, so a student can fake a result. Use LTI for grades that matter.
- One SCO per package. `buildManifest` already accepts several.
- The zip is built in memory, so very large videos are better hosted elsewhere.
- The SCORM schema files (XSD) are not included. A strict package checker may ask for them.
