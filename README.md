# scorm-exporter

Turns a folder of HTML, Markdown, slides, video and quizzes into a SCORM 1.2 or SCORM 2004 zip for Moodle or another LMS.

**Testing status:** checked with automated tests and in a browser with mock SCORM APIs based on Moodle 4.5's source code. Neither version has been uploaded to a real LMS yet.

## Export a lesson

You need Node 22 or later. Put the lesson in a folder with a `scorm.json` file, then run:

```sh
npx scorm-exporter export path/to/lesson --out lesson.zip
npx scorm-exporter validate lesson.zip
```

In a copy of the [source](https://github.com/carsonhung/scorm-exporter), run `npm install` first. `npm run sample` then exports [the sample lesson](examples/sample-lesson) in both versions to `out/`. To try any zip in the mock LMS, run `npm run preview -- lesson.zip` and open http://localhost:4173.

## SCORM 1.2 or 2004?

The same lesson folder works for both. Choose with `--format`:

```sh
npx scorm-exporter export path/to/lesson --format scorm2004
```

- **`scorm12`** (default): use this for Moodle.
- **`scorm2004`** (4th Edition): use this for an LMS that asks for it. Moodle's documentation says SCORM 2004 is not supported and that only some packages may appear to work, so try one on a test course first.

In SCORM 2004, finishing and passing are separate. A failed quiz is reported as completed *and* failed.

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
LessonTracker.session.reportQuiz(85); // sends the score, and passed or failed
LessonTracker.session.complete();     // marks the lesson completed, with no score
```

`session.place`, `session.loadProgress()` and `session.saveProgress(text)` store progress. Keep the text within 4096 characters so that it fits both versions. Keep the launch page open for the whole lesson, because leaving it ends the session. A page that already has its own SCORM code is left unchanged, and can only be exported as that version.

## Upload to Moodle

Use a `scorm12` zip.

1. Turn editing on in the course, choose **Add an activity or resource**, then **SCORM package**.
2. Enter a name and upload the zip as it is. Do not unzip it.
3. Under **Grade**, set **Grading method** to **Highest grade** and **Maximum grade** to 100. For lessons without a quiz, use **Learning objects**.
4. Under **Attempts management**, set the number of attempts.
5. For activity completion, use **Require status** and tick **Passed** for quiz lessons, or **Completed** for the others.
6. Save, open the lesson as a test student, finish the quiz and check the activity's reports.

If no score arrives, an administrator can turn on **Activate API debug and tracing** in the SCORM package settings.

## Use it from code

```sh
npm install scorm-exporter
```

```ts
import { exportLesson, exportLessonToFile, validatePackage } from "scorm-exporter";

const { zip, warnings } = await exportLesson("path/to/lesson"); // options: { config, format: "scorm2004" }
const issues = validatePackage(zip);
```

## Limits

- Scores come from the student's browser, and the quiz answers are inside the package, so a student can fake a result. Use LTI for grades that matter.
- One SCO per package. `buildManifest` already accepts several.
- The zip is built in memory, so very large videos are better hosted elsewhere.
- The SCORM schema files (XSD) are not included. A strict package checker may ask for them.

## Notes for later versions

**SCORM 2004 edition.** The 4th Edition is the newest, and the parts used here are the same in the 3rd. Moodle's code treats both alike. Sequencing and navigation rules are left out, apart from the two settings that let an LMS start the lesson and leave its status to the lesson.

**Tin Can (xAPI)** is not supported. To leave room for it:

- lessons only use `Tracker` in `browser/tracker.ts`, which has no SCORM names. xAPI would be another `Backend`.
- each package format has its own entry in `src/manifest.ts`. A Tin Can package uses `tincan.xml`. The validator would need its own checks.

xAPI also needs a Learning Record Store (LRS) to receive the results. Moodle's SCORM documentation lists third-party plugins for Tin Can, such as `mod_tincanlaunch`. Check that a plugin supports your Moodle version before relying on it.

## License

[MIT](LICENSE)
