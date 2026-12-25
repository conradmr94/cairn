// The session server: Undivided's loopback HTTP API over a session service (requirements N5, N7, N11).
//
//   const srv = await startSessionServer({ adapter, port?: 0, host?: "127.0.0.1", maxBodyBytes? });
//   srv.port, srv.host, srv.origin, srv.token, srv.service, srv.close()
//
// Routes (JSON in and out; errors are { error: string }):
//   GET  /                              the page (web/mindfulness/index.html, with the token), see "Where the page comes from" below. `?s=`,
//                                       `?p=` and `?w=` are the page's own.
//   GET  /api/hello                     { undivided: true, version }: nothing else, no token. It is how a second `undivided` command tells
//                                       that the port is Undivided's. Read only; the Host, Origin and cross-site rules below apply.
//   GET  /api/capabilities?connection=  the adapter's { modes, models, commands }; the models are those of the connection of that name (the one
//                                       in use when not given). `commands` is the SDK's slash commands
//                                       [{ name, description, argumentHint? }], less those the requirements keep in the CLI.
//   GET  /api/commands?cwd=             { commands }: what `/` offers in a session started in that folder (user and project skills, custom
//                                       commands and plugins included), less the commands the requirements keep in the CLI, for the
//                                       new-session window before a session exists. `cwd` must be an absolute path of an existing folder
//                                       (400). Needs `X-Undivided-Token` (403 without it; it names a project's own commands, and can start a
//                                       Claude Code process), besides the Host, Origin and cross-site rules below. 502 when Claude Code
//                                       cannot say. Sends no prompt, and saves nothing.
//   GET  /api/sessions                  live sessions: [{ id, sessionId, title, cwd, phase, turnOk, now, turnStartedAt, turnEndedAt, turnMs,
//                                       turnEnd, mode, model, effort, waiting, waitingFor, ended }]. A reloaded page finds its session here.
//                                       `now`, the times and `turnEnd` say what it is doing, since when, and how its last turn ended (service.js: list). `waitingFor` is
//                                       null, or for a session waiting on the user the first waiting request in words, on one line
//                                       and at most 120 characters: a tool request is the tool and its subject ("Write fake.txt":
//                                       the label of its one open step) or, when that step cannot be told, the tool alone; a question its first
//                                       line, a plan "a plan to approve". Nothing else of the request, and no bidi or invisible characters.
//   POST /api/sessions                  { cwd, mode?, model?, effort?, connection? } -> { id }. `connection` is the name of one below; the
//                                       session keeps it. 400 in words when it cannot be used. A resume takes the one in use.
//   GET  /api/connections               { connections: [{ name, kind, words, perUse, builtIn, inUse, problem }], inUse, offers:
//                                       [{ variable, kind, address?, words }], problem, canChange }: what sessions can run on (src/connections.js).
//                                       Never a key, nor any part of one. `canChange` is false in LAN mode. Needs `X-Undivided-Token`.
//   POST /api/connections               { kind, name?, address?, header?, key | keyFrom, allowPlain?, use? } -> the same list. 400 in
//                                       words, never with what was sent. In LAN mode 403: over plain HTTP the key could be read on the way,
//                                       so it is added on the computer itself (`undivided connect`). So is a removal.
//   POST /api/connections/remove        { name } -> the same list
//   POST /api/connections/use           { name } -> the same list: the one new sessions use. Works in LAN mode too.
//   GET  /api/ready?connection=         { state: "ready" | "signed_out" | "refused" | "unknown", words }: whether a session could start on that
//                                       connection (none given: the one in use) and, if not, what to do first, in a sentence (ready.js). For
//                                       the Claude login it asks Claude Code who is signed in (it can start a process): no prompt is sent, and
//                                       nothing about the account is in the answer. Needs the token.
//   GET  /api/programs?cwd=             { cwd, state, list: [{ from, runs }], more, mark }: what a project in that folder starts by itself (hooks, MCP
//                                       servers, settings that run commands), and whether it may: "none" (there is nothing), "trusted" (Claude Code
//                                       has the folder as trusted), "yes", "no" or "ask". `X-Undivided-Token` as a POST. Nothing is started.
//   POST /api/programs                  { cwd, start, seen? } -> the same: a person's answer for that folder. To let them start, `seen` has to be
//                                       the `mark` of the list that was shown; 409 with the list of now when it is another one.
//   Each of the three POST /api/sessions that open a session, and a rewind, answers 409 { error, programs: the same } while the state is "ask":
//   nothing was started or written. The page asks the person, and then sends it again.
//   GET  /api/dirs?path=&hidden=        { path, parent, home, dirs, truncated }: the names of the folders inside `path` (absolute, or
//                                       starting with ~; the home folder when not given), sorted, at most 500; hidden ones only with
//                                       hidden=1. For choosing where a session starts. Names only. 400 for a path that is not absolute,
//                                       404 when there is no folder there, 403 when it cannot be read. Needs `X-Undivided-Token`.
//   GET  /api/lines                     { projects: { [cwd]: { next?: { text, at }, lastHere? } }, sessions: { [sessionId]: { here?: { text, at } } } }:
//                                       the lines the person left for themselves, and when they were last in a project (lines.js; `at` and
//                                       `lastHere` in milliseconds). Needs `X-Undivided-Token`. 502 in words when the file does not read.
//   PUT  /api/lines                     { cwd, next: text | null }, { cwd, visit: true } or { sessionId, here: text | null } -> the same, with
//                                       the change in it. `sessionId` is Claude Code's id (`sessionId` in GET /api/sessions). 400 in words for a
//                                       text over 280 characters or anything else. The token, Origin and Host rules of a POST. Nothing of it
//                                       reaches a session, its adapter or its folder. Every open session stream, watched ones too, gets
//                                       `event: lines` with that answer; a page with no stream open asks again when it is looked at.
//   POST /api/scratch                   {} -> { cwd }: makes a new, empty folder under ~/.undivided/scratch/ for a session started
//                                       without a folder, and says where it is. Nothing is started.
//   POST /api/sessions                  { resume: <session id>, mode?, model?, effort? } -> { id, connection? }: `connection` is the one
//                                       it runs on now, given when there is more than one, for the page to say.
//                                       opens a past session again. The folder is the past session's own: a `cwd`
//                                       in the body is not read. The new session's state starts with the past one's
//                                       history, and nothing is sent to it. 400 for an id of the wrong shape, a
//                                       session with no folder or whose folder is gone; 404 for one the adapter does
//                                       not list; 409 `{ error, id }` when an Undivided session already has it open (`id` is
//                                       that session; null while it is still being opened); 429 at the cap; 501 when
//                                       the adapter cannot do past sessions. "Continue the latest" in a folder is
//                                       a resume of the newest entry of GET /api/past with that cwd.
//   GET  /api/past                      past sessions, every project, newest first:
//                                       [{ sessionId, cwd, title, updatedAt, startedIn, liveId }]. `liveId` is the
//                                       Undivided session that has it open, else null. `startedIn` is where it was started
//                                       when that is known, else null. Undivided cannot tell whether a terminal is running
//                                       a session: a client should say so before a resume. All of them, or a page:
//                                       ?limit=<1..1000>&offset=<0..> (400 for anything else).
//   GET  /api/past/:id                  one past session as a full SessionState (the adapter's history folded by the
//                                       same `reduce`); the text is never cut. Read only. Found by its id however many
//                                       sessions there are.
//                                       Both past routes carry every project's titles and transcripts, so they need
//                                       `X-Undivided-Token` as a POST does (403 without), besides the rules below.
//   After /clear the session has a new Claude Code session id (`state.id`, the `session` event). The new id is not a
//   route key: GET and the stream answer 404 for it, and the id the session was opened under keeps working.
//   GET  /api/sessions/:id/stream       server-sent events. The first frame is `event: state` with a full
//                                       SessionState; every later frame is `event: event` with one
//                                       SessionEvent, or `event: lines` (no `id:`, see /api/lines). Each other frame has an `id:` that counts events: the state's
//                                       id is the count so far, so the next frame's id is one more. A
//                                       reconnecting client always gets a fresh `state` and replaces what
//                                       it had (it never needs to merge). `event: end` closes a finished stream.
//   POST /api/sessions/:id/prompt       { text, images? }. `images`: [{ mediaType, base64 }], up to MAX_IMAGES (5), each at
//                                       most 5 MiB of base64, 15 MiB in all; png, jpeg, gif or webp. `text` may be empty only
//                                       when there is an image. A refusal is a 400 in words ({ error }) before anything is
//                                       sent (413 when it is the size); the state's prompt item carries each image's type and
//                                       byte size, never the bytes. A command the requirements keep in the CLI (/doctor, /login ...)
//                                       is not sent: 400 { error, command } where the error says to run it in the terminal.
//                                       Body limit: 16 MiB for this route (images plus text, which is at most 512 KiB),
//                                       1 MiB (`maxBodyBytes`) for every other. A `maxBodyBytes` that is set
//                                       also bounds this route, so a test can make both small.
//   POST /api/sessions/:id/drop         { name, base64 } -> { path, original }: a dropped file that is not an image (at most
//                                       10 MiB). The file of that name and those bytes in the session's folder, relative to it
//                                       (`original: true`), or else a copy kept under ~/.undivided/drops/ (its absolute path).
//                                       Nothing is sent to the session: the page puts the path in the message box.
//   POST /api/drop                      { cwd?, name, base64 } -> { path, original }: the same before a session exists (the
//                                       new-session window); `cwd` is the folder it will start in, when one is chosen.
//   GET  /api/files?cwd=&q=             { files, truncated }: as /api/sessions/:id/files, for a folder a session will start in.
//   GET  /api/sessions/:id/commands     { commands }: that session's slash commands (a project's own included), as above.
//                                       Needs `X-Undivided-Token` (403 without), as the past routes do.
//   GET  /api/sessions/:id/files?q=     { files, truncated }: up to 50 paths relative to the session's folder whose path
//                                       contains `q` (at most 200 characters; 400 for a `..` segment or a NUL). Names only: no
//                                       route here returns a file's contents. git's file list or a bounded walk, links that
//                                       lead out of the folder never listed (files.js). 404 for an unknown session or a
//                                       folder that is gone. Needs `X-Undivided-Token`; nothing is done before that is checked,
//                                       and it never reaches the adapter session.
//   POST /api/sessions/:id/interrupt    {}
//   POST /api/sessions/:id/stop-task    { taskId }: stops a background task. Only a task the session itself reported
//                                       (its `background` list) and that is still running: 400 without a string
//                                       taskId, 404 "no such task" for any other id, 409 (with the reason) once it has
//                                       ended, while a stop is on the way, or when Claude Code could not stop it. Sends the
//                                       session no prompt. Needs the token and the same Origin and Host rules as the
//                                       other POST routes.
//   POST /api/sessions/:id/answer       { requestId, answer }, where answer is
//                                         { allow: true, answers?, choice?, mode? }  or  { allow: false, message? }
//                                       `allow` must be exactly true or false. answers: { [question]: text | [text] },
//                                       one for every question of a question request. choice: the index of one of
//                                       the request's `suggestions`, echoed back to the agent (it may write a rule
//                                       or a setting). mode: "acceptEdits", only to approve a plan. An answer that
//                                       does not fit its request is a 400 in words and the request stays open;
//                                       an unknown request is a 404. Fields that mean nothing are not passed on.
//   POST /api/sessions/:id/mode         { mode }
//   POST /api/sessions/:id/model        { model, effort? }
//   GET  /api/sessions/:id/claude-ai    { can, why?, keys, unread?, keysBeside?, unreadBeside?, agree }: whether this session can be connected to claude.ai (a beta), and if not,
//                                       why, in a sentence. `keys` are the names, never the values, of the saved keys that stand in the
//                                       conversation; `unread: true` when it could not be looked for them. `keysBeside` and `unreadBeside` are the
//                                       same for what else Claude Code kept of the project, which can be read there. `agree` is the number of the
//                                       text a person agrees to (claude-ai.js: AGREE). Read only: Claude Code is asked nothing and no process
//                                       is started. Needs `X-Undivided-Token`.
//   POST /api/sessions/:id/claude-ai    { on: true, agree, keys? } -> { url }: connects it, after a person's confirmed press and never otherwise.
//                                       `url` is where it is there (null: not known). It is stored at Anthropic from then on. 403 in LAN mode; 400
//                                       when `agree` is not this server's number; 409 `{ error, keys, keysBeside? }` when a saved key stands
//                                       in the conversation or beside it that `keys` does not name; 409 in words when it cannot be done, claude.ai refused, or it is
//                                       being connected already. One that is connected answers with its url, and nothing is done.
//                                       { on: false } -> { confirmed }: disconnects it, or stops connecting; `confirmed: false` when Claude
//                                       Code did not say so in time. In LAN mode too.
//   POST /api/sessions/:id/close        {}  closes the adapter session; it leaves the list and its streams end
//
// Session acts. All of them need the token and the same Origin and Host rules as the other routes; a
// refusal is decided here or in the service, before the adapter or the SDK is asked to do anything, and none of them sends a
// prompt or answers a request.
//   POST /api/sessions/:id/title        { title } -> { title }: renames a live session through its own query. The title is
//                                       trimmed and must be 1 to 200 characters on one line (400 in words otherwise). The answer
//                                       is the title as stored (the SDK can fail after it wrote it; Undivided reads it back). 502 when
//                                       Claude Code could not. The state's `title` and GET /api/sessions follow.
//   POST /api/past/:id/title            { title } -> { title }: the same for a session by its id. One that Undivided has open is renamed
//                                       through that session; any other through the SDK. 400 for an id of the wrong shape, 404 for
//                                       one the adapter does not list.
//   POST /api/sessions                  { fork: <session id>, at?: <prompt id>, mode?, model?, effort? } -> { id }
//                                       a new live session that is a fork of that session (open or not); the original is not
//                                       touched. `at` is the `promptId` of a prompt item of the original: the fork holds everything
//                                       before it (without `at`: everything). The new state has `forkedFrom: { sessionId, at }` (a
//                                       reload does not: a transcript does not say it). 400 for a bad id or body or for the first
//                                       prompt (nothing is before it), 404 for an unknown session or prompt, 409 when the original
//                                       is in the middle of a turn, 429 at the cap, 501 when the adapter cannot fork.
//   GET  /api/sessions/:id/rewind?to=<prompt id>   the dry run: { files, added, removed, conversation, more?, outside? }.
//                                       `files` are the files a rewind to before that prompt would change, relative to the session's
//                                       folder where inside it (a path outside it stays absolute), at most 200 of them: `more` says
//                                       how many others there were (absent: none); `outside` lists those of `files` that are not in
//                                       the session's folder (absent: none). `added` and `removed` are Claude Code's line counts.
//                                       `conversation` is whether the conversation can be rewound to it too (false for the first
//                                       prompt). Changes nothing. Needs the token. 400 without `to`, 404 for a session or prompt that
//                                       is not there (a prompt from before a /clear is not), 409 { error } while a turn runs, while a
//                                       background task or a subagent is running (the error names it), or while another act (a
//                                       restore, another check) is under way, and 409 { error: <Claude Code's reason>, conversation }
//                                       when it says it cannot.
//   POST /api/sessions/:id/rewind       { to, files?, conversation?, expect?, more? } -> { id, skipped?, left?, unchecked? }
//                                       `files` puts the files back; `expect` is then REQUIRED (400 without it): the `files` of the
//                                       preview the user saw, as strings, in any order, and `more` the preview's `more` when it had
//                                       one. A fresh dry run is taken first; if it does not name exactly those files nothing is
//                                       restored and the answer is 409 { error, changed: true, files, added, removed, conversation,
//                                       more?, outside? }: the new list, to ask the user again with. Then the restore, then one more
//                                       dry run to see what is still different, and a `rewound` item in the live log (a reload
//                                       does not show it). The answer carries `skipped` (links the restore did not follow) and `left`
//                                       (files still differing, relative as in the preview) only when there are some, and
//                                       `unchecked: true` when the second look failed; the marker says the same in words.
//                                       `conversation` forks the conversation just before that prompt into a new live session and
//                                       answers its id (the original stays open); with files only, `id` is the original's. Both do
//                                       the restore first, then the fork. At least one of the two must be true. Refused with nothing
//                                       done: 400 for the first prompt as a conversation, for files without `expect` or a bad
//                                       `expect`/`more`, 404 for a prompt that is not this session's, 409 mid-turn, with a background
//                                       task or subagent running, with another act under way, when ended, or when Claude Code says it
//                                       cannot (its words are the error), 429 at the cap. 502 { error } when Claude Code failed; a
//                                       restore that stopped partway says so and that the files may have changed (the log has a
//                                       marker with `failed: true`); if the files were put back and the fork then failed, the error
//                                       says so. A fork with a bad mode, model or effort is refused with 400 before it is written.
//
// Watching and the diff. All of these need the token (403 without), as the other past routes do.
//   GET  /api/past/:id/stream           server-sent events, as /api/sessions/:id/stream, for a past session that another process runs:
//                                       the first frame is `event: state` (a SessionState with `watching: true`, a `watchNote` that says
//                                       in words that it cannot be driven from here, and `heldElsewhere` / `heldStatus` when known); then
//                                       `event: event` frames as the transcript grows (rows in order, once each; `held` when the other
//                                       process's status changes). When a second writer branched the list, a new `event: state` frame
//                                       replaces the whole state (its log has a `notice` item that says so); the client replaces what it
//                                       had. 400 for an id of the wrong shape, 404 for one the adapter does not list, 409 `{ error, id }`
//                                       when an Undivided session has it open (that one is Undivided's own: use its stream), 429 at the cap of
//                                       watched sessions (`watch.maxWatched`, 8). The page closing stops the polling when no one else
//                                       listens. Undivided reads the transcript through the adapter and never writes to a watched session.
//   While a session is watched, every route that would change it answers 409 `{ error, watching: true }` in words ("running elsewhere ...
//   only watching it"), before the adapter is asked anything: POST /api/sessions/:id/(prompt|interrupt|answer|mode|model|close|stop-task|
//   title|rewind|claude-ai), GET /api/sessions/:id/(rewind|claude-ai), POST /api/past/:id/title, POST /api/sessions { fork } and { resume } of that id.
//   POST /api/sessions { resume, confirm? }  a session another process seems to hold (GET /api/past says `heldElsewhere: true`) is
//                                       refused with 409 `{ error, heldElsewhere: true, heldStatus?, needsConfirm: true }` in words
//                                       (two writers lose a turn) unless the body has `confirm: true` (400 for any other `confirm`); with it
//                                       the resume goes on. Undivided never sets it: a person does, after reading the error. POST
//                                       /api/past/:id/title of such a session is refused the same way (409, no `needsConfirm`).
//   GET  /api/past                      entries also carry `heldElsewhere: true | false | null` (null: not known) and, when true and known,
//                                       `heldStatus`. GET /api/past/:id carries them in its state when known.
//   GET  /api/sessions/:id/changes      { basis, files: [{ path, status, added, removed, from?, untracked?, binary?, partial? }], truncated }:
//   GET  /api/past/:id/changes          the uncommitted changes in the session's folder against HEAD (staged and unstaged together) and
//                                       its untracked, not ignored files, read with git (changes.js: arguments, bounds, what git is kept
//                                       from running). `basis` says in words what that is and that it can include the user's own edits and
//                                       leaves out anything already committed. A folder with no git work tree, no git, no folder, or a git
//                                       too slow is 200 with `{ basis, files: [], truncated: false, unavailable: <words>, reason }`; so is a partial clone read with a
//                                       git older than 2.45 (reason git_too_old) and a folder whose own git config names a clean/process filter (repo_filters).
//                                       404 for an unknown session. Reading only.
//   GET  /api/sessions/:id/changes/file?path=   { path, diff, truncated, binary? }: one file's diff, from the same list (unified diff text,
//   GET  /api/past/:id/changes/file?path=       an untracked file's content as `+` lines, a binary file `binary: true` and no text; cut at
//                                       256 KiB with `truncated`). 400 for a path that is absent, absolute, has a `..` segment or a NUL,
//                                       or is a link that leads out of the folder; 403 for one of Undivided's own files that hold a key or a
//                                       password; 404 for a path that is not in the list; 409 `{ error,
//                                       reason }` when there is no list to take it from (as above).
//
// The files panel: read-only, in the session's folder; the folder is the session's own (a live session's, or
// the past session's), never a path the page sends. All four need the token and the same Origin and Host rules (403 without, before
// the session is looked up). 404 for an unknown session, a session with no folder, or a folder that is gone.
//   GET  /api/sessions/:id/tree?path=   { path, entries: [{ name, kind: "dir" | "file", size?, ignored? }], truncated }: what is in the
//   GET  /api/past/:id/tree?path=       folder `path` (relative to the session's folder; none or "" is the folder itself), one level:
//                                       folders first, then names, at most 500 (`truncated`). `ignored: true` marks what git ignores
//                                       (listed, not hidden). `.git` is never listed, nor a link that leads out of the folder or
//                                       nowhere. 400 for a path that is absolute, has a `..` segment (either slash) or a NUL, or is
//                                       a file; 404 for one that is not there, leads out of the folder once links are followed, or
//                                       is `.git` (files.js: listTree).
//   GET  /api/sessions/:id/file?path=   { path, size, text, truncated } (the first 512 KiB, as UTF-8 text), or { path, size, binary: true }
//   GET  /api/past/:id/file?path=       for a file that is not text (a NUL early on, bytes that are not UTF-8: no bytes are sent), or
//                                       { path, size, image: true } for a PNG, JPEG, GIF or WebP known by its first bytes (an SVG is
//                                       text), at most 10 MiB (bigger is `binary`). The same refusals as the tree; a folder is 400, and one of
//                                       Undivided's own files that hold a key or a password is 403. A saved key in any other text is
//                                       taken out, here, in a diff and in what the terminal prints.
//   GET  .../file?path=&raw=1           the image's own bytes, with its Content-Type, `X-Content-Type-Options: nosniff` and
//                                       `Content-Security-Policy: sandbox`. 415 for anything that is not one of those four images by
//                                       its first bytes (an SVG, a text file named .png, ...). The page reads it with the token and
//                                       shows it as a data: URL: an <img src> sends no header, so it could not ask for it itself.
//
// The terminal (shell.js). A LIVE session only: a past session has no terminal (404). One command at a time, run
// in the session's own folder (read here, never from the page), as `$SHELL -lc <command>` (else `/bin/sh -c`), with no terminal and no
// keyboard, in Undivided's environment less the API key variables. Not written to the session's transcript; Claude does not see it. Every
// route needs `X-Undivided-Token`, and a POST the same Origin and Host rules as the others; nothing is looked up or run before that is checked.
//   POST /api/sessions/:id/shell        { command } -> { runId }. 400 in words for a command that is not text, is empty, is over 8 KiB or has a
//                                       NUL; 409 while this session's run is not over (it goes on), when the folder is gone or when the session
//                                       has ended; 404 for an unknown session; 409 for a session that is only watched.
//   GET  /api/sessions/:id/shell        { runId: null } when nothing has run, else { runId, command, running }: the session's latest run (it
//                                       is kept until the next one starts), so a reloaded page can read its output again.
//   GET  /api/sessions/:id/shell/:runId/stream   server-sent events for that run: `out { text }` and `err { text }` (what is kept of the
//                                       output first, the last 1 MiB, then what comes), `exit { code, signal, truncated }` (`truncated`: older
//                                       output was dropped) and the stream ends. 404 for a run that is not the session's latest. A reader that
//                                       falls 4 MiB behind is dropped; it reads again from the start.
//   POST /api/sessions/:id/shell/:runId/stop     {} -> { ok: true }: SIGTERM to the run's process group, SIGKILL after 3 s; 404 for a run
//                                       that is not the session's latest. Every run also ends when its session is closed and when Undivided stops.
//
// Sessions are never closed for being idle (N11: closing the page does not stop a session); they are
// closed by this route or at shutdown. A session whose adapter ended on its own stays listed (`ended: true`) and
// readable over the state and stream routes until this route closes it; it does not count toward the cap. At most
// `maxSessions` (16) run at once: 429 beyond that.
//
// What protects it (N5):
// - By default it listens on 127.0.0.1. Another `host` (undivided --host) is LAN mode: it is refused unless the caller passes `noAuth`
//   (or, later, a login); undivided.js decides which. This server then widens the Host and Origin rules below.
// - Every request's `Host` must be this server's own loopback host:port (127.0.0.1 or localhost), the
//   old server's rule. That blocks DNS rebinding. In LAN mode it may also be any IP literal, this machine's name or <name>.local,
//   with the port, and an Origin must be exactly http://<that Host>.
// - Every POST needs `X-Undivided-Token` (random per launch, 256 bits, compared in constant time) and an
//   `Origin` that is this server's own origin. Otherwise 403, and nothing else is looked at: the
//   body is not read, the session id is not looked up, the adapter is not called.
// - A GET that carries an `Origin` header (a cross-origin fetch does) must match too, else 403. An
//   /api GET whose `Sec-Fetch-Site` is present and is not `same-origin` or `none` is refused (403): a
//   page on another site can send a no-cors GET that passes the Host check, and it must not be able to
//   make Undivided do work (`/api/capabilities` can start a Claude Code process).
// - No CORS headers are ever sent, so another origin cannot read any response, and an OPTIONS
//   preflight is not answered with permission. Responses carry Cross-Origin-Resource-Policy: same-origin.
// - Bodies must be application/json and at most `maxBodyBytes` (default 1 MiB; a prompt's, 16 MiB): 415 / 413 otherwise.
// - A new session's `cwd` must be an absolute path to an existing directory.
// - A session id (`resume`, or in /api/past/:id) must have the shape of one (a UUID) before anything else is done
//   with it: it is never passed to the adapter, the SDK or a path otherwise.
//
// Where the page comes from, and how it gets the token:
//   One gate for keys: `wire()` makes the JSON of every answer and every frame of every stream, and takes the saved keys out of it, so a route
//   cannot forget to. Only an image's own bytes and the pages themselves do not go through it.
//   The token is written into the HTML this server serves, as `<meta name="undivided-token" content="...">`,
//   and the page's script reads it from there and sends it as `X-Undivided-Token`. There is no endpoint
//   that returns the token. Another origin cannot read the HTML (no CORS, a cross-origin fetch with
//   `no-cors` gets an opaque response, a request with another Origin or Host gets 403, framing is
//   refused by CSP and X-Frame-Options), so only a page this server served ever sees it.
//   Every HTML page goes through `renderPage()` below.
//
// E5 (static files): the one place to add them is `serveStatic()`. It is called for any GET that is not
// an /api route; return true when it answered. HTML it serves must pass through `renderPage()`.
import http from "node:http";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createSessionService, SessionEnded, TooManySessions, TooManyWatched, AlreadyLive, BadSessionId, PastNotFound, NotSupported, UnknownTask, TaskEnded, SessionBusy, NoSuchPrompt, CannotRewind, RewindChanged, ActFailed, RunningElsewhere, HeldElsewhere } from "./service.js";
import { AGREE, ClaudeAiRefused, LAN_WORDS } from "./claude-ai.js";
import { ChangePathRefused, createChanges } from "./changes.js";
import { ActRefused, BadTitle } from "../adapter/acts.js";
import { AnswerRefused, cleanAnswer, resolveAnswer } from "../adapter/answers.js";
import { isSessionId } from "../adapter/session-id.js";
import { ImageRefused, checkImages } from "../adapter/images.js";
import { CliOnlyCommand } from "../adapter/commands.js";
import { FileQueryRefused, TreePathRefused, checkQuery, listFiles, listTree, readFile, readImage } from "./files.js";
import { DirRefused, listDirs, makeScratch } from "./dirs.js";
import { DropRefused, placeDrop } from "./drops.js";
import { ShellRefused, createShells } from "./shell.js";
import { ConnectionRefused, connectionsPath } from "../connections.js";
import { authPath } from "../auth.js";
import { oldAuthPath } from "../migrate.js";
import { LinesRefused, createLines, linesPath } from "./lines.js";
import { createPrivateFiles } from "./private-files.js";
import { createReady } from "./ready.js";
import { createLoginLimiter } from "./login-limit.js";
import { CSS as LOGIN_CSS, LOGIN_CHECK_MS, createLogin, loginPage } from "./login.js";

const DEFAULT_MAX_BODY = 1024 * 1024;
// A prompt may carry images: MAX_TOTAL_IMAGE_BASE64 (15 MiB) of them and at most MAX_PROMPT_TEXT of text, with the JSON around
// them, fit in 16 MiB. Nothing else takes more than DEFAULT_MAX_BODY.
const MAX_LINE_BODY = 32 * 1024;
const DEFAULT_PROMPT_BODY = 16 * 1024 * 1024;
const MAX_PROMPT_TEXT = 512 * 1024;
const MAX_DRAIN = 64 * 1024 * 1024; // an oversized body is read and discarded up to this much before the 413 (see readJson)
const DRAIN_MS = 5000;
const MAX_BUFFERED = 8 * 1024 * 1024; // events a stream client may be behind by before it is dropped (the state frame, however large, comes on top)
const MAX_SHELL_BEHIND = 4 * 1024 * 1024; // output a terminal reader may be behind by before it is dropped
const PING_MS = 15_000;
const STALL_PINGS = 4; // a stream whose buffer has not gone down in this many pings is dropped
const MAX_PAGE = 1000;

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

// The sign-in page policy: the main page's, plus its own form (form-action 'self'; the main page's is 'none').
const LOGIN_CSP = CSP.replace("form-action 'none'", "form-action 'self'");
const MAX_LOGIN_BODY = 4096;

const PAGE = "mindfulness"; // the folder under web/ that holds the page (index.html) and its look

const PLACEHOLDER_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Undivided</title></head>
<body><p>Undivided: the session service is running. The page that drives it arrives with the client.</p></body></html>
`;

/** Puts the launch token into an HTML page, and says there when the agent is the fake one (the page shows it). */
function renderPage(html, token, fake) {
  const meta = `<meta name="undivided-token" content="${token}">${fake ? '<meta name="undivided-fake" content="yes">' : ""}`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}${meta}`) : meta + html;
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
let VERSION = "unknown";
try { VERSION = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).version ?? VERSION; } catch { /* an install without package.json */ }
const STATIC_TYPES = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".woff2": "font/woff2", ".ttf": "font/ttf" };
const SAFE_SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

/**
 * The file a GET path maps to, or null (see serveStatic).
 * @param {string} pathname
 * @param {string} webDir the web/ folder
 */
function staticFile(pathname, webDir) {
  if (pathname === "/") return path.join(webDir, PAGE, "index.html");
  if (pathname === "/src/session/state.js") return path.join(REPO_ROOT, "src", "session", "state.js");
  if (!pathname.startsWith("/web/")) return null;
  const segments = pathname.slice(1).split("/");
  if (!segments.every((s) => SAFE_SEGMENT.test(s))) return null;
  if (!STATIC_TYPES[path.extname(pathname)]) return null;
  const file = path.join(webDir, ...segments.slice(1));
  return file.startsWith(webDir + path.sep) ? file : null;
}

const LOOPBACK_HOSTS = { "127.0.0.1": "127.0.0.1", localhost: "localhost", "::1": "[::1]", "[::1]": "[::1]" };

/** Is `host` (what `--host` / the `host` option names) a loopback address: 127.0.0.0/8, ::1 or localhost? Anything else is LAN mode. */
export function isLoopbackHost(host) {
  return host in LOOPBACK_HOSTS || (net.isIPv4(host) && host.startsWith("127."));
}

/** Does `host` (an IP literal as `--host` normalises it) listen on every interface? */
export const isWildcardHost = (host) => host === "0.0.0.0" || host === "::";

/** The address to connect to for a server bound to `host`: a wildcard is reached through its loopback address. The one place that maps it. */
export const loopbackFor = (host) => (host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host);

/** How a URL names `host`: an IPv6 literal gets brackets, a wildcard bind is reached through its loopback address. */
function urlHostFor(host) {
  const addr = loopbackFor(host);
  return net.isIPv6(addr) ? `[${addr}]` : addr;
}

/**
 * LAN mode only: is this `Host` header one of ours? Loopback names, any IP literal, this machine's name and `<name>.local`, each with
 * the port we listen on. An IP literal cannot be a DNS-rebinding name, so any is fine; any other name has to be our own.
 */
function lanHostOk(header, port, machine) {
  const m = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/i.exec(header ?? "");
  if (!m || Number(m[2] ?? 80) !== port) return false; // a browser leaves out port 80
  const name = m[1].toLowerCase();
  if (name.startsWith("[")) return net.isIPv6(name.slice(1, -1));
  return net.isIPv4(name) || name === "localhost" || name === machine || name === `${machine}.local`;
}

/**
 * `webDir` (another web/ folder) is for tests.
 * A non-loopback `host` (LAN mode) is refused unless `noAuth` is true (no login: anyone who can reach the port can use it) or `login` is
 * true (every route but /api/hello and the sign-in page needs the session cookie of a sign-in with the password in ~/.undivided/auth.json).
 * `loginOptions` (tests) goes to createLogin: `file` (a function returning the path of auth.json), `readRecord`, `verify`, `maxSessions`.
 * `delayMs` is the first wait after repeated wrong passwords (1000 by default).
 * @param {{ adapter: Object, connections?: Object, fake?: boolean, port?: number, host?: string, maxBodyBytes?: number, maxPromptBodyBytes?: number, closeTimeoutMs?: number, maxSessions?: number, maxEnded?: number, onWarning?: (message: string) => void, pingMs?: number, watch?: Object, changes?: Object, shell?: Object, webDir?: string, noAuth?: boolean, login?: boolean, loginOptions?: { file?: () => string, readRecord?: () => Object | null, verify?: Function, maxSessions?: number }, delayMs?: number }} opts
 */
export async function startSessionServer({ adapter, connections = null, fake = false, port = 4378, host = "127.0.0.1", maxBodyBytes = DEFAULT_MAX_BODY, maxPromptBodyBytes = maxBodyBytes === DEFAULT_MAX_BODY ? DEFAULT_PROMPT_BODY : maxBodyBytes, closeTimeoutMs, maxSessions, maxEnded, onWarning, pingMs = PING_MS, watch, changes: changesOptions, shell: shellOptions, webDir = path.join(REPO_ROOT, "web"), home, noAuth = false, login: withLogin = false, loginOptions, delayMs } = {}) {
  // LAN mode: bound to something other than loopback. Who may then connect (a login, or --no-auth) is decided by the caller, undivided.js.
  const lan = !isLoopbackHost(host);
  // Defence in depth: a caller that passes only a non-loopback host does not get an open server. It has to say it wants no login.
  if (noAuth && withLogin) throw new Error("noAuth and login contradict each other: pass one");
  if (lan && !noAuth && !withLogin) throw new Error(`Undivided listens on a loopback address only (127.0.0.1, localhost or ::1), not ${host}, unless the caller opts in with noAuth or login`);
  // The login (login.js) gates every route but /api/hello and its own page.
  const login = withLogin ? createLogin({ ...loginOptions, port: () => actualPort, onChange: () => endStaleStreams() }) : null;
  // Wrong passwords wait longer each time (login-limit.js); delayMs is the first wait (a test seam: the default suits people).
  const limit = withLogin ? createLoginLimiter({ delayMs }) : null;
  const sessionOf = new WeakMap(); // request -> the session id gate() let it in under
  let loginWatch = null;
  /** True when a stream may start: no login, or the session that admitted this request is still good right now (no await since gate()). */
  function admitStream(req, res) {
    if (!login) return true;
    const sid = sessionOf.get(req);
    if (sid && login.alive(sid)) {
      // Watch auth.json while any stream is open, so a password change cuts it within LOGIN_CHECK_MS even if no request arrives.
      loginWatch ??= setInterval(() => (clients.size === 0 ? (clearInterval(loginWatch), (loginWatch = null)) : login.refresh()), LOGIN_CHECK_MS);
      loginWatch.unref?.();
      return true;
    }
    fail(res, 401, "sign in at /login");
    return false;
  }
  /** After a password change: end the streams of sign-ins that are no longer good. */
  function endStaleStreams() {
    for (const c of [...clients]) {
      if (c.sid !== null && login.alive(c.sid)) continue; // no session id counts as signed out: it fails closed
      c.done();
      c.res.end();
    }
  }
  const urlHost = LOOPBACK_HOSTS[host] ?? urlHostFor(host);
  const machine = os.hostname().toLowerCase();

  // A saved key is not for the page, whatever it is asked to show: the files that hold one are refused, and one that is in something else is taken out.
  const isPrivate = createPrivateFiles([connectionsPath(), authPath(), oldAuthPath(), ...(connections?.file ? [connections.file] : [])]);
  const wire = (value) => JSON.stringify(connections ? connections.redact(value) : value);
  const shells = createShells({ ...(connections ? { variables: connections.variables, keyStream: connections.keyStream } : {}), ...(shellOptions ?? {}) });
  const lines = createLines({ file: linesPath(home, fake) }); // what is written while trying the fake agent stays out of the person's own
  const service = createSessionService({ adapter, ...(closeTimeoutMs ? { closeTimeoutMs } : {}), ...(maxSessions ? { maxSessions } : {}), ...(maxEnded ? { maxEnded } : {}), ...(onWarning ? { onWarning } : {}), ...(watch ? { watch } : {}), onDrop: (gone) => shells.end(gone.id) }); // what a terminal ran goes with its session
  const changes = createChanges({ isPrivate, ...(changesOptions ?? {}) });
  const token = crypto.randomBytes(32).toString("base64url");
  // Which run of Undivided this is: a header on hello, and in the note `undivided stop` reads (src/run-state.js), so that a note left by
  // another run is never taken for this one. It opens nothing; it is not the token.
  const instance = crypto.randomUUID();
  const tokenDigest = crypto.createHash("sha256").update(token).digest();
  const clients = new Set(); // open streams: { res, done, sid, say? } (say: a session's, which other news can go out on)
  let actualPort = port;
  const ready = createReady({ adapter, connections, ...(home ? { home } : {}) });
  let allowedHosts = new Set();
  let allowedOrigins = new Set();

  const tokenOk = (given) =>
    typeof given === "string" && crypto.timingSafeEqual(crypto.createHash("sha256").update(given).digest(), tokenDigest);

  function reply(res, status, body, type = "application/json", extra = {}) {
    res.writeHead(status, {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      ...extra,
    });
    res.end(body);
  }
  const json = (res, status, value) => reply(res, status, wire(value));
  const fail = (res, status, message) => json(res, status, { error: message });

  /**
   * Static files (E5). Only these are ever served:
   *   /                          web/mindfulness/index.html (through renderPage, so it carries the token)
   *   /web/<path>                a .js, .css, .html, .woff2 or .ttf file under web/ (the store, the kit, and the page's folder with its fonts)
   *   /src/session/state.js      the reducer, unchanged, which the store imports
   * Anything else answers false and becomes a 404. A path is served only if it is made of plain name
   * segments (letters, digits, `.`, `_`, `-`; none starting with a dot): no `..`, no encoded bytes, no backslash.
   */
  function serveStatic(req, res, url) {
    const file = staticFile(url.pathname, webDir);
    if (!file) return false;
    let body;
    try {
      if (!fs.statSync(file).isFile()) return false;
      body = /\.(woff2|ttf)$/.test(file) ? fs.readFileSync(file) : fs.readFileSync(file, "utf8"); // a font is bytes, not text
    } catch {
      if (url.pathname !== "/") return false;
      body = PLACEHOLDER_PAGE; // no web/mindfulness/index.html (an install without the client)
    }
    if (url.pathname === "/" || file.endsWith(".html")) {
      reply(res, 200, renderPage(body, token, fake), "text/html; charset=utf-8", { "Content-Security-Policy": CSP, "X-Frame-Options": "DENY" });
    } else {
      reply(res, 200, body, STATIC_TYPES[path.extname(file)]);
    }
    return true;
  }

  /**
   * Reads a JSON object body, at most `maxBytes`. Rejects with { status, message }. A body that is too big is read and thrown
   * away (up to MAX_DRAIN) before the 413 is sent, so that a client still writing it gets the answer instead of a reset; one
   * beyond that is answered at once and its connection closed.
   */
  function readJson(req, res, maxBytes = maxBodyBytes) {
    return new Promise((resolve, reject) => {
      if (!/^application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "")) return reject({ status: 415, message: "send application/json" });
      const declared = Number(req.headers["content-length"]);
      const chunks = [];
      let size = 0;
      let over = false;
      if (declared > maxBytes) return tooBig();
      req.on("data", (c) => {
        if (over) return;
        size += c.length;
        if (size > maxBytes) {
          chunks.length = 0;
          return tooBig();
        }
        chunks.push(c);
      });
      req.on("end", () => {
        if (over) return;
        let value;
        try { value = JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"); } catch { return reject({ status: 400, message: "the body is not valid JSON" }); }
        if (!value || typeof value !== "object" || Array.isArray(value)) return reject({ status: 400, message: "the body must be a JSON object" });
        resolve(value);
      });
      req.on("error", () => reject({ status: 400, message: "the request failed" }));
      function tooBig() {
        if (over) return;
        over = true;
        const refusal = { status: 413, message: `the body is over ${maxBytes} bytes`, close: true };
        let drained = size;
        let answered = false;
        const answer = () => {
          if (answered) return;
          answered = true;
          clearTimeout(timer);
          reject(refusal);
        };
        const timer = setTimeout(answer, DRAIN_MS);
        timer.unref?.();
        req.on("data", (c) => {
          drained += c.length;
          if (drained > MAX_DRAIN) answer();
        });
        req.once("end", answer);
        req.once("close", answer);
        req.resume();
      }
    });
  }

  /** Resolves `cwd` to the real path of an existing directory: { cwd } or { error }. */
  async function checkCwd(cwd) {
    if (typeof cwd !== "string" || !cwd) return { error: "cwd is required" };
    if (!path.isAbsolute(cwd)) return { error: "cwd must be an absolute path" };
    try {
      const real = await fs.promises.realpath(path.resolve(cwd));
      if (!(await fs.promises.stat(real)).isDirectory()) return { error: "cwd is not a directory" };
      return { cwd: real };
    } catch {
      return { error: "cwd does not exist" };
    }
  }

  /** The `limit` and `offset` of GET /api/past: { page } (empty for all of them) or { error }. */
  function pageOf(params) {
    const page = {};
    for (const [name, min, max] of [["limit", 1, MAX_PAGE], ["offset", 0, Number.MAX_SAFE_INTEGER]]) {
      if (!params.has(name)) continue;
      const text = params.get(name);
      const n = /^\d{1,15}$/.test(text) ? Number(text) : NaN;
      if (!(n >= min && n <= max)) return { error: `${name} must be a whole number from ${min} to ${max}` };
      page[name] = n;
    }
    if (page.offset !== undefined && page.limit === undefined) page.limit = MAX_PAGE; // an offset alone is a page, not the rest of the list
    return { page: Object.keys(page).length ? page : undefined };
  }

  const optionalString = (v) => v === undefined || (typeof v === "string" && v !== "");

  // ---- routes ---------------------------------------------------------------------------------

  /** Past-session errors as responses. */
  function pastFailure(res, e) {
    if (e instanceof BadSessionId) return fail(res, 400, e.message);
    if (e instanceof PastNotFound) return fail(res, 404, e.message);
    if (e instanceof NotSupported) return fail(res, 501, e.message);
    if (e instanceof AlreadyLive) return json(res, 409, { error: e.message, id: e.liveId });
    if (e instanceof TooManySessions || e instanceof TooManyWatched) return fail(res, 429, e.message);
    if (e instanceof RunningElsewhere) return json(res, 409, { error: e.message, watching: true });
    if (e instanceof HeldElsewhere) return heldRefusal(res, e);
    return fail(res, 502, "Undivided could not read the past sessions");
  }

  /** What a folder would start by itself, as the page gets it (src/adapter/programs.js). */
  const programsOf = (cwd, { state, list, more, mark }) => ({ cwd, state, list, more, mark });
  /** Nobody has said whether the project's own programs may start: 409 with what they are, for the page to ask. False when it is something else. */
  function programsAsked(res, e) {
    if (e?.name !== "ProgramsAsked") return false;
    json(res, 409, { error: e.message, programs: programsOf(e.cwd, e.look) });
    return true;
  }

  /** A session another process seems to hold: 409 in words, with what a client needs to ask the user. */
  function heldRefusal(res, e) {
    return json(res, 409, { error: e.message, heldElsewhere: true, ...(e.heldStatus ? { heldStatus: e.heldStatus } : {}), ...(e.needsConfirm ? { needsConfirm: true } : {}) });
  }

  /** POST /api/sessions { resume }: the id is checked first, then whether it is open; the folder comes from the past session. */
  async function resumeSession(res, body) {
    const { resume, mode, model, effort, confirm } = body;
    if (!isSessionId(resume)) return fail(res, 400, "resume must be a session id");
    if (![mode, model, effort].every(optionalString)) return fail(res, 400, "mode, model and effort must be strings");
    if (confirm !== undefined && typeof confirm !== "boolean") return fail(res, 400, "confirm must be true or false");
    if (service.isWatching(resume)) return pastFailure(res, new RunningElsewhere());
    const open = service.liveOf(resume);
    if (open) return pastFailure(res, new AlreadyLive(open.id));
    let past;
    try {
      past = await service.findPast(resume);
    } catch (e) {
      return pastFailure(res, e);
    }
    if (!past.cwd) return fail(res, 400, "that session does not say which folder it was in, so Undivided cannot resume it");
    const checked = await checkCwd(past.cwd);
    if (checked.error) return fail(res, 400, `the folder of that session cannot be used: ${checked.error}`);
    try {
      const live = await service.resume({ ...past, cwd: checked.cwd }, { mode, model, effort, ...(confirm === true ? { confirm: true } : {}) });
      // It runs on the connection in use now, which may not be the one it ran on before: said when there is more than one to speak of.
      const runsOn = live.state.connection?.name;
      return json(res, 200, { id: live.id, ...(runsOn && connections?.list().connections.length > 1 ? { connection: runsOn } : {}) });
    } catch (e) {
      if (e instanceof AlreadyLive || e instanceof TooManySessions || e instanceof NotSupported || e instanceof BadSessionId || e instanceof RunningElsewhere || e instanceof HeldElsewhere) return pastFailure(res, e);
      if (programsAsked(res, e)) return;
      return fail(res, 400, e?.message ?? "could not resume the session");
    }
  }

  /** What a session act (rename, fork, rewind) refused or failed at, as a response; false when it is not one of those. */
  function actFailure(res, e) {
    if (programsAsked(res, e)) return true;
    if (e instanceof BadTitle) return fail(res, 400, e.message), true;
    if (e instanceof NoSuchPrompt || e instanceof PastNotFound) return fail(res, 404, e.message), true;
    if (e instanceof BadSessionId) return fail(res, 400, e.message), true;
    if (e instanceof ActRefused) return fail(res, { first_prompt: 400, nothing_to_do: 400, expect_required: 400, bad_options: 400, no_such_prompt: 404, no_such_session: 404 }[e.code] ?? 409, e.message), true;
    if (e instanceof RewindChanged) {
      const { files, added, removed, conversation, more, outside } = e;
      return json(res, 409, { error: e.message, changed: true, files, added, removed, conversation, ...(more ? { more } : {}), ...(outside ? { outside } : {}) }), true;
    }
    if (e instanceof SessionBusy || e instanceof SessionEnded) return fail(res, 409, e instanceof SessionEnded ? "the session has ended" : e.message), true;
    if (e instanceof CannotRewind) return json(res, 409, { error: e.message, ...(typeof e.conversation === "boolean" ? { conversation: e.conversation } : {}) }), true;
    if (e instanceof TooManySessions) return fail(res, 429, e.message), true;
    if (e instanceof NotSupported) return fail(res, 501, e.message), true;
    if (e instanceof AlreadyLive) return json(res, 409, { error: e.message, id: e.liveId }), true;
    if (e instanceof RunningElsewhere) return json(res, 409, { error: e.message, watching: true }), true;
    if (e instanceof HeldElsewhere) return heldRefusal(res, e), true;
    if (e instanceof ActFailed) return fail(res, 502, e.message), true;
    return false;
  }

  /** POST /api/sessions { fork, at? }: the shapes are checked, then the folder; the rest is the service's. */
  async function forkSession(res, body) {
    const { fork, at, mode, model, effort } = body;
    if (!isSessionId(fork)) return fail(res, 400, "fork must be a session id");
    if (at !== undefined && (typeof at !== "string" || !at)) return fail(res, 400, "at must be a prompt id");
    if (![mode, model, effort].every(optionalString)) return fail(res, 400, "mode, model and effort must be strings");
    try {
      const open = service.liveOf(fork);
      const cwd = open ? open.cwd : (await service.findPast(fork)).cwd;
      if (!cwd) return fail(res, 400, "that session does not say which folder it was in, so Undivided cannot open a fork of it");
      const checked = await checkCwd(cwd);
      if (checked.error) return fail(res, 400, `the folder of that session cannot be used: ${checked.error}`);
      const live = await service.fork(fork, { at, cwd: checked.cwd, mode, model, effort });
      return json(res, 200, { id: live.id });
    } catch (e) {
      if (actFailure(res, e)) return;
      throw e;
    }
  }

  /** POST /api/past/:id/title */
  async function pastTitle(req, res, sessionId) {
    const body = await readJson(req, res);
    if (!isSessionId(sessionId)) return fail(res, 400, "that is not a session id");
    try {
      return json(res, 200, { title: await service.renamePast(sessionId, body.title) });
    } catch (e) {
      if (actFailure(res, e)) return;
      throw e;
    }
  }

  const connectionList = () => ({ ...connections.list(), canChange: !lan });

  /** POST /api/connections and its two others. What was sent is never repeated: it holds a key. */
  async function connectionPost(req, res, act) {
    const body = await readJson(req, res, maxBodyBytes);
    if (!connections) return fail(res, 501, "Undivided was started without connections");
    if (lan && act !== "use") {
      return fail(res, 403, "Connections are added and removed on the computer Undivided runs on, with: undivided connect. Over the network the page is plain http, so a key typed here could be read on the way.");
    }
    try {
      if (act === "add") {
        const { kind, name, address, header, key, keyFrom, allowPlain, use } = body;
        await connections.add({ kind, name, address, header, key, keyFrom, allowPlain, use });
      } else await connections[act](body.name);
      return json(res, 200, connectionList());
    } catch (e) {
      if (e instanceof ConnectionRefused) return json(res, e.code === "missing" ? 404 : 400, { error: e.message, reason: e.code });
      return fail(res, 502, "Undivided could not change the connections");
    }
  }

  /** PUT /api/lines: the one route that is a PUT. The token, Origin and Host were checked before this. */
  async function putLines(req, res) {
    const body = await readJson(req, res, Math.min(maxBodyBytes, MAX_LINE_BODY));
    let kept;
    try {
      const { cwd, next, visit, sessionId, here } = body;
      kept = await lines.write({ cwd, next, visit, sessionId, here });
    } catch (e) {
      if (e instanceof LinesRefused) return fail(res, e.status, e.message);
      throw e;
    }
    json(res, 200, kept);
    for (const c of [...clients]) c.say?.("lines", kept);
  }

  async function post(req, res, url) {
    const past = /^\/api\/past\/([^/]+)\/title$/.exec(url.pathname);
    if (past) return pastTitle(req, res, past[1]);
    if (url.pathname === "/api/scratch") {
      await readJson(req, res, maxBodyBytes);
      try {
        return json(res, 200, { cwd: await makeScratch(home ? { home } : {}) });
      } catch {
        return fail(res, 502, "Undivided could not make a scratch folder");
      }
    }
    if (url.pathname === "/api/drop") {
      // A file dropped on the new-session window, before the session exists: `cwd` is the folder it will start in, if one is chosen.
      const body = await readJson(req, res, maxPromptBodyBytes);
      let cwd = null;
      if (body.cwd !== undefined && body.cwd !== null && body.cwd !== "") {
        const checked = await checkCwd(body.cwd);
        if (checked.error) return fail(res, 400, checked.error);
        cwd = checked.cwd;
      }
      return dropFile(res, cwd, body);
    }
    if (url.pathname === "/api/programs") {
      const body = await readJson(req, res, maxBodyBytes);
      if (!adapter.programs) return fail(res, 501, "this adapter does not look at what a project starts");
      const checked = await checkCwd(body.cwd);
      if (checked.error) return fail(res, 400, checked.error);
      try {
        return json(res, 200, programsOf(checked.cwd, await adapter.programs.answer(checked.cwd, { start: body.start, seen: body.seen })));
      } catch (e) {
        if (programsAsked(res, e)) return;
        if (e?.name === "ProgramsRefused") return fail(res, e.status, e.message);
        throw e;
      }
    }
    const change = /^\/api\/connections(?:\/(use|remove))?$/.exec(url.pathname);
    if (change) return connectionPost(req, res, change[1] ?? "add");
    const sh = /^\/api\/sessions\/([^/]+)\/shell(?:\/([^/]+)\/stop)?$/.exec(url.pathname);
    if (sh) return shellPost(req, res, sh[1], sh[2]);
    const m = /^\/api\/sessions(?:\/([^/]+)\/(prompt|interrupt|answer|mode|model|close|stop-task|title|rewind|drop|claude-ai))?$/.exec(url.pathname);
    if (!m) return fail(res, 404, "not found");
    const [, id, action] = m;
    const body = await readJson(req, res, action === "prompt" || action === "drop" ? maxPromptBodyBytes : maxBodyBytes);

    if (!id) {
      const { mode, model, effort, connection } = body;
      if (!optionalString(connection)) return fail(res, 400, "connection must be the name of a connection");
      if (body.resume !== undefined) return resumeSession(res, body);
      if (body.fork !== undefined) return forkSession(res, body);
      const checked = await checkCwd(body.cwd);
      if (checked.error) return fail(res, 400, checked.error);
      const cwd = checked.cwd;
      if (![mode, model, effort].every(optionalString)) return fail(res, 400, "mode, model and effort must be strings");
      let live;
      try {
        live = service.create({ cwd, mode, model, effort, ...(connection !== undefined ? { connection } : {}) });
      } catch (e) {
        if (e instanceof TooManySessions) return fail(res, 429, e.message);
        if (programsAsked(res, e)) return;
        return fail(res, 400, e?.message ?? "could not start the session");
      }
      return json(res, 200, { id: live.id });
    }

    const live = service.get(id);
    if (!live) {
      if (service.isWatching(id)) return pastFailure(res, new RunningElsewhere()); // watched: only read, never driven
      return fail(res, 404, "no such session");
    }
    try {
      switch (action) {
        case "prompt": {
          if (body.text !== undefined && typeof body.text !== "string") return fail(res, 400, "text must be a string");
          if (body.images !== undefined && !Array.isArray(body.images)) return fail(res, 400, "images must be a list of { mediaType, base64 }");
          const text = body.text ?? "";
          if (text.length > MAX_PROMPT_TEXT) return fail(res, 413, `the text is over ${MAX_PROMPT_TEXT} characters`);
          let images;
          try {
            images = checkImages(body.images); // the reason in words, before the session is asked anything
          } catch (e) {
            if (e instanceof ImageRefused) return fail(res, e.tooLarge ? 413 : 400, e.message);
            throw e;
          }
          if (!text.trim() && !images.length) return fail(res, 400, "text is required");
          live.send(text, images.length ? { images } : undefined);
          break;
        }
        case "drop":
          // A dropped file that is not an image: where Claude Code can read it (drops.js). Nothing is sent to the session.
          return dropFile(res, live.cwd ?? null, body);
        case "interrupt":
          await live.interrupt();
          break;
        case "close":
          await live.close();
          break;
        case "stop-task":
          if (typeof body.taskId !== "string" || !body.taskId) return fail(res, 400, "taskId is required");
          await live.stopTask(body.taskId);
          break;
        case "answer": {
          const { requestId, answer } = body;
          if (typeof requestId !== "string" || !requestId) return fail(res, 400, "requestId is required");
          // Nothing is approved unless the answer says so in as many words (N4).
          if (!answer || typeof answer !== "object" || typeof answer.allow !== "boolean") return fail(res, 400, "answer must be { allow: true | false }");
          if (answer.message !== undefined && typeof answer.message !== "string") return fail(res, 400, "answer.message must be a string");
          const request = live.state.requests.find((r) => r.requestId === requestId);
          if (!request) return fail(res, 404, "no such request");
          // The same checks the adapter makes, so a refusal reads the same and nothing half-right is passed on.
          try {
            resolveAnswer({ type: request.type, input: request.input ?? {}, questions: request.questions ?? [], suggestions: request.suggestions ?? [] }, answer);
          } catch (e) {
            if (e instanceof AnswerRefused) return fail(res, 400, e.message);
            throw e;
          }
          live.answer(requestId, cleanAnswer(answer));
          break;
        }
        case "title":
          return json(res, 200, { title: await live.rename(body.title) });
        case "rewind": {
          const { to, files, conversation, expect, more } = body;
          if (typeof to !== "string" || !to) return fail(res, 400, "to must be the id of a prompt");
          if (![files, conversation].every((v) => v === undefined || typeof v === "boolean")) return fail(res, 400, "files and conversation must be true or false");
          if (files !== true && conversation !== true) return fail(res, 400, "say what to rewind: files, conversation, or both");
          if (expect !== undefined && !(Array.isArray(expect) && expect.every((f) => typeof f === "string"))) return fail(res, 400, "expect must be the list of files you were shown, as strings");
          if (more !== undefined && !(Number.isInteger(more) && more >= 0)) return fail(res, 400, "more must be a whole number");
          return json(res, 200, await live.rewind({ to, files: files === true, conversation: conversation === true, expect, more }));
        }
        case "claude-ai": {
          const { on, agree, keys = [] } = body;
          if (typeof on !== "boolean") return fail(res, 400, "on must be true or false");
          if (!on) return json(res, 200, await live.claudeAi.disconnect());
          // Over the network the page is plain http, and whoever reads it could agree for the person.
          if (lan) return fail(res, 403, LAN_WORDS);
          if (agree !== AGREE) return fail(res, 400, "This page shows an older text than the one there is to agree to. Reload it, and read it again.");
          if (!Array.isArray(keys) || !keys.every((k) => typeof k === "string")) return fail(res, 400, "keys must be the names of the keys you were shown");
          return json(res, 200, await live.claudeAi.connect({ keys }));
        }
        case "mode":
          if (typeof body.mode !== "string" || !body.mode) return fail(res, 400, "mode is required");
          await live.setMode(body.mode);
          break;
        case "model":
          if (typeof body.model !== "string" || !body.model) return fail(res, 400, "model is required");
          if (body.effort !== undefined && body.effort !== null && typeof body.effort !== "string") return fail(res, 400, "effort must be a string");
          await live.setModel(body.model, body.effort ?? undefined);
          break;
      }
    } catch (e) {
      if (e instanceof ClaudeAiRefused && e.found) return json(res, 409, { error: e.message, ...e.found });
      if (action !== "mode" && action !== "model" && actFailure(res, e)) return;
      if (e instanceof SessionEnded) return fail(res, 409, "the session has ended");
      if (e instanceof UnknownTask) return fail(res, 404, "no such task");
      if (e instanceof TaskEnded) return fail(res, 409, e.message);
      if (e instanceof NotSupported) return fail(res, 501, e.message);
      if (e instanceof AnswerRefused) return fail(res, 400, e.message);
      if (e instanceof CliOnlyCommand) return json(res, 400, { error: e.message, command: e.command });
      if (e instanceof ImageRefused) return fail(res, e.tooLarge ? 413 : 400, e.message);
      return fail(res, action === "mode" || action === "model" ? 400 : 500, e?.message ?? "the session refused that");
    }
    return json(res, 200, { ok: true });
  }

  /** A dropped file, for the folder a session is in or will be in (none: a copy is kept). */
  async function dropFile(res, cwd, body) {
    if (typeof body.name !== "string" || typeof body.base64 !== "string") return fail(res, 400, "a drop is { name, base64 }");
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(body.base64)) return fail(res, 400, "base64 is not base64");
    try {
      return json(res, 200, await placeDrop(cwd, body.name, Buffer.from(body.base64, "base64"), home ? { home } : {}));
    } catch (e) {
      if (e instanceof DropRefused) return fail(res, e.status, e.message);
      return fail(res, 502, "Undivided could not keep the dropped file");
    }
  }

  /** GET /api/sessions/:id/files?q=: names only, inside the session's folder (files.js). */
  async function filesRoute(res, live, url) {
    const q = url.searchParams.get("q") ?? "";
    try {
      checkQuery(q);
    } catch (e) {
      return fail(res, 400, e.message);
    }
    if (!live.cwd) return fail(res, 404, "that session has no folder");
    try {
      return json(res, 200, await listFiles(live.cwd, q));
    } catch (e) {
      if (e instanceof FileQueryRefused) return fail(res, 400, e.message);
      if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return fail(res, 404, "the session's folder is gone");
      return fail(res, 500, "Undivided could not list the files");
    }
  }

  /** GET .../tree and .../file for a folder: the answer of files.js as a response. */
  async function treeRoute(res, cwd, which, url) {
    // A folder that is not a whole path (an odd transcript) would be read from wherever Undivided was started: it is no folder.
    if (!cwd || typeof cwd !== "string" || !path.isAbsolute(cwd)) return fail(res, 404, "that session has no folder");
    const wanted = url.searchParams.get("path");
    try {
      if (which === "tree") return json(res, 200, await listTree(cwd, wanted ?? ""));
      if (wanted === null) return fail(res, 400, "path must be the name of a file");
      if (url.searchParams.get("raw") === "1") {
        const image = await readImage(cwd, wanted, { isPrivate });
        return reply(res, 200, image.bytes, image.type, { "Content-Security-Policy": "sandbox" });
      }
      return json(res, 200, await readFile(cwd, wanted, { isPrivate }));
    } catch (e) {
      if (e instanceof TreePathRefused) return fail(res, e.status, e.message);
      if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return fail(res, 404, "the session's folder is gone");
      return fail(res, 500, "Undivided could not read that");
    }
  }

  /** POST /api/sessions/:id/shell and /api/sessions/:id/shell/:runId/stop (shell.js). The token, Origin and Host were checked before this. */
  async function shellPost(req, res, id, runId) {
    const body = await readJson(req, res, maxBodyBytes);
    const live = service.get(id);
    if (!live) {
      if (service.isWatching(id)) return pastFailure(res, new RunningElsewhere());
      return fail(res, 404, "no such session");
    }
    if (runId !== undefined) return shells.stop(id, runId) ? json(res, 200, { ok: true }) : fail(res, 404, "no such run");
    if (live.ended) return fail(res, 409, "This session has ended, so nothing can be run in it any more.");
    try {
      return json(res, 200, shells.start(id, live.cwd, body.command));
    } catch (e) {
      if (e instanceof ShellRefused) return fail(res, e.status, e.message);
      throw e;
    }
  }

  /** GET /api/sessions/:id/shell and .../shell/:runId/stream. */
  function shellGet(req, res, id, runId) {
    if (!service.get(id)) return fail(res, 404, "no such session");
    if (runId === undefined) return json(res, 200, shells.current(id) ?? { runId: null });
    if (shells.current(id)?.runId !== runId) return fail(res, 404, "no such run");
    if (!admitStream(req, res)) return;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      Connection: "keep-alive",
    });
    const client = { res, done: () => {}, sid: sessionOf.get(req) ?? null }; // sid: the sign-in that let it in (gate()), so a password change can end it
    const frame = (event, data) => {
      res.write(`event: ${event}\ndata: ${wire(data)}\n\n`);
      if (res.writableLength > MAX_SHELL_BEHIND) res.destroy(); // not reading: it reads again from the start
    };
    let ping = null;
    let sub = null;
    let finished = false;
    const finishStream = () => {
      if (finished) return;
      finished = true;
      clearInterval(ping);
      clients.delete(client);
      sub?.unsubscribe();
    };
    client.done = finishStream;
    clients.add(client);
    ping = setInterval(() => res.write(": ping\n\n"), pingMs);
    ping.unref?.();
    req.on("close", finishStream);
    res.on("close", finishStream);
    sub = shells.subscribe(id, runId, {
      onOut: (kind, text) => frame(kind, { text }),
      onExit: (exit) => {
        frame("exit", exit);
        res.end();
        finishStream();
      },
    });
    if (finished) sub?.unsubscribe();
  }

  /** GET .../changes and .../changes/file for a folder: the answer of changes.js as a response. */
  async function changesRoute(res, cwd, file, url) {
    cwd ??= ""; // no folder: changes.js answers that it is gone
    try {
      if (!file) return json(res, 200, await changes.list(cwd));
      const wanted = url.searchParams.get("path");
      if (wanted === null) return fail(res, 400, "path must be the name of a changed file, as the list gives it");
      const answer = await changes.diff(cwd, wanted);
      if (answer.unavailable) return json(res, 409, { error: answer.unavailable, reason: answer.reason });
      return json(res, 200, answer);
    } catch (e) {
      if (e instanceof ChangePathRefused) return fail(res, e.status, e.message);
      return fail(res, 500, "Undivided could not read the changes");
    }
  }

  function stream(req, res, live) {
    if (!admitStream(req, res)) return;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      Connection: "keep-alive",
    });
    const client = { res, done: () => {}, sid: sessionOf.get(req) ?? null }; // sid: the sign-in that let it in (gate()), so a password change can end it
    // How far behind the reader may be before it is dropped. The state frame can be of any size (a resumed session's
    // may be many megabytes), so it is allowed on top of the cap; what is held back beyond it is events.
    let limit = MAX_BUFFERED;
    const write = (event, data, seq) => {
      const frame = `${seq === undefined ? "" : `id: ${seq}\n`}event: ${event}\ndata: ${wire(data)}\n\n`;
      if (event === "state") limit += Buffer.byteLength(frame);
      res.write(frame); // the socket buffers what the reader has not taken yet
      if (res.writableLength > limit) res.destroy(); // the client is not reading; it will reconnect for a fresh state
    };
    let ping = null;
    let lastBuffered = Infinity;
    let stalls = 0;
    const finishStream = () => {
      clearInterval(ping);
      clients.delete(client);
      sub?.unsubscribe();
    };
    // Subscribe and take the state in one step: the first event after this state is the next one.
    const sub = live.subscribe({
      onEvent: (event, seq) => write("event", event, seq),
      onState: (state, seq) => write("state", state, seq), // a watched session's list was rebuilt: the client replaces what it had
      onEnd: () => {
        write("end", { reason: "ended" });
        res.end();
        finishStream();
      },
    });
    write("state", sub.state, sub.seq);
    client.say = write;
    client.done = finishStream;
    clients.add(client);
    if (sub.ended) {
      write("end", { reason: "ended" });
      res.end();
      return finishStream();
    }
    ping = setInterval(() => {
      // A reader that has taken nothing since the last ping is counted; a few pings in a row and it is dropped,
      // so one that never drains does not hold a large frame in memory for ever.
      const buffered = res.writableLength;
      stalls = buffered > 0 && buffered >= lastBuffered ? stalls + 1 : 0;
      if (stalls >= STALL_PINGS) return res.destroy();
      res.write(": ping\n\n");
      lastBuffered = res.writableLength;
    }, pingMs);
    ping.unref?.();
    req.on("close", finishStream);
    res.on("close", finishStream);
  }

  /**
   * The login's one check, run in handle() after the Host and Origin rules and before any routing. True when it answered the request;
   * false when the request may go on (it has a good session, or it is /api/hello). Nothing else is reachable without a session: pages
   * go to /login (any GET that is not under /api, /web or /src), everything else is 401.
   */
  async function gate(req, res, url, origin) {
    const p = url.pathname;
    // same-origin, not no-referrer: a browser's form post then carries its real Origin (with no-referrer it sends "null", which is refused).
    const loginHeaders = { "Content-Security-Policy": LOGIN_CSP, "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin" };
    const done = (...args) => (reply(...args), true);
    if (req.method === "GET" && p === "/api/hello") return false;
    if (req.method === "GET" && p === "/login/style.css") return done(res, 200, LOGIN_CSS, "text/css; charset=utf-8");
    if (p === "/login") {
      if (req.method === "GET") return done(res, 200, loginPage(login.ready() ? "" : "No password is set. Run `undivided password` on the machine running Undivided."), "text/html; charset=utf-8", loginHeaders);
      if (req.method !== "POST") return done(res, 405, JSON.stringify({ error: "method not allowed" }));
      // The sign-in is a POST like any other for Origin; it has no launch token to send (it is what leads to the page that has one).
      if (origin === undefined) return done(res, 403, JSON.stringify({ error: "an Origin header is required" }));
      const site = req.headers["sec-fetch-site"]; // a sign-in another site starts for the user would sign them in as the attacker chose
      if (site !== undefined && site !== "same-origin") return done(res, 403, JSON.stringify({ error: "forbidden: cross-site request" }));
      if (!/^application\/x-www-form-urlencoded\s*(;|$)/i.test(req.headers["content-type"] ?? "")) return done(res, 415, JSON.stringify({ error: "send application/x-www-form-urlencoded" }));
      const body = await readSmall(req, MAX_LOGIN_BODY);
      const form = new URLSearchParams(body ?? ""); // null: too long to be the password, so it is a wrong one
      // The client is the socket peer, never a header: those are the client's to write. A locked or busy client costs no hash.
      const addr = req.socket.remoteAddress;
      const slot = limit.begin(addr); // reserves the attempt before the hash, so a burst cannot get more tries than the rules allow
      if (!slot.ok) return done(res, 429, loginPage("Too many tries. Wait a moment and try again."), "text/html; charset=utf-8", { ...loginHeaders, "Retry-After": String(Math.max(1, Math.ceil(slot.retryAfterMs / 1000))) });
      let sid;
      try {
        sid = await login.signIn(req, form.get("password") ?? "");
      } finally {
        limit.end(addr);
      }
      if (!sid) return limit.fail(addr), done(res, 401, loginPage("That password is not right."), "text/html; charset=utf-8", loginHeaders);
      limit.succeed(addr);
      return done(res, 303, "", "text/plain", { Location: "/", "Set-Cookie": `${login.cookieName}=${sid}; HttpOnly; SameSite=Strict; Path=/` });
    }
    const sid = login.session(req);
    if (sid) return sessionOf.set(req, sid), false;
    if (req.method === "GET" && !/^\/(api|web|src)\//.test(p)) return done(res, 303, "", "text/plain", { Location: "/login" });
    return done(res, 401, JSON.stringify({ error: "sign in at /login" }));
  }

  /** A small request body as text; null when it is longer than `max` bytes (the rest is read and dropped, up to MAX_DRAIN). */
  function readSmall(req, max) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on("data", (c) => {
        size += c.length;
        if (size > MAX_DRAIN) return reject({ status: 413, message: "too large", close: true });
        if (size <= max) chunks.push(c);
      });
      req.on("end", () => resolve(size > max ? null : Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  async function handle(req, res) {
    // Host: this server's own loopback host:port only.
    if (!(lan ? lanHostOk(req.headers.host, actualPort, machine) : allowedHosts.has(req.headers.host))) return reply(res, 403, "forbidden host\n", "text/plain");
    let url;
    try { url = new URL(req.url, `http://${req.headers.host}`); } catch { return reply(res, 400, "bad request\n", "text/plain"); }

    const site = req.headers["sec-fetch-site"];
    if (url.pathname.startsWith("/api/") && req.method === "GET" && site !== undefined && site !== "same-origin" && site !== "none") return fail(res, 403, "forbidden: cross-site request");

    const origin = req.headers.origin;
    if (origin !== undefined && !(lan ? origin === `http://${req.headers.host}` : allowedOrigins.has(origin))) return fail(res, 403, "forbidden origin");

    if (login && (await gate(req, res, url, origin))) return;

    if (req.method === "POST") {
      if (origin === undefined) return fail(res, 403, "an Origin header is required");
      if (!tokenOk(req.headers["x-undivided-token"])) return fail(res, 403, "a valid X-Undivided-Token is required");
      return post(req, res, url);
    }
    if (req.method === "PUT" && url.pathname === "/api/lines") {
      if (origin === undefined) return fail(res, 403, "an Origin header is required");
      if (!tokenOk(req.headers["x-undivided-token"])) return fail(res, 403, "a valid X-Undivided-Token is required");
      return putLines(req, res);
    }
    if (req.method !== "GET") return fail(res, 405, "method not allowed");

    if (url.pathname === "/api/hello") res.setHeader("X-Undivided-Instance", instance);
    if (url.pathname === "/api/hello") return json(res, 200, { undivided: true, version: VERSION });
    if (url.pathname === "/api/capabilities") {
      try {
        const connection = url.searchParams.get("connection");
        return json(res, 200, await service.capabilities(connection ? { connection } : undefined));
      } catch (e) {
        return fail(res, 502, e?.message ?? "the adapter could not say what it supports");
      }
    }
    if (url.pathname === "/api/connections") {
      if (!tokenOk(req.headers["x-undivided-token"])) return fail(res, 403, "a valid X-Undivided-Token is required");
      if (!connections) return fail(res, 501, "Undivided was started without connections");
      return json(res, 200, connectionList());
    }
    if (url.pathname === "/api/lines") {
      // What someone wrote for themselves: not for a page that has no token.
      if (!tokenOk(req.headers["x-undivided-token"])) return fail(res, 403, "a valid X-Undivided-Token is required");
      try {
        return json(res, 200, lines.read());
      } catch (e) {
        if (e instanceof LinesRefused) return fail(res, e.status, e.message);
        throw e;
      }
    }
    if (url.pathname === "/api/programs") {
      // Commands out of a project's files: not for a page that has no token. Nothing is read before this, and nothing is started.
      if (!tokenOk(req.headers["x-undivided-token"])) return fail(res, 403, "a valid X-Undivided-Token is required");
      const checked = await checkCwd(url.searchParams.get("cwd"));
      if (checked.error) return fail(res, 400, checked.error);
      return json(res, 200, adapter.programs ? programsOf(checked.cwd, adapter.programs.look(checked.cwd)) : { cwd: checked.cwd, state: "none", list: [], more: 0, mark: "" });
    }
    if (url.pathname === "/api/ready") {
      // It can start a Claude Code process: not for a page that has no token.
      if (!tokenOk(req.headers["x-undivided-token"])) return fail(res, 403, "a valid X-Undivided-Token is required");
      return json(res, 200, await ready(url.searchParams.get("connection") || null));
    }
    if (url.pathname === "/api/sessions") return json(res, 200, service.list());
    if ((url.pathname === "/api/past" || url.pathname.startsWith("/api/past/")) && !tokenOk(req.headers["x-undivided-token"])) {
      return fail(res, 403, "a valid X-Undivided-Token is required"); // every project's titles and transcripts: nothing is read before this
    }
    if (url.pathname === "/api/dirs") {
      // Folder names anywhere on this computer: not for a page that has no token. Nothing is read before this.
      if (!tokenOk(req.headers["x-undivided-token"])) return fail(res, 403, "a valid X-Undivided-Token is required");
      try {
        return json(res, 200, await listDirs(url.searchParams.get("path"), { ...(home ? { home } : {}), hidden: url.searchParams.get("hidden") === "1" }));
      } catch (e) {
        if (e instanceof DirRefused) return fail(res, e.status, e.message);
        return fail(res, 502, "Undivided could not read that folder");
      }
    }
    if (url.pathname === "/api/files") {
      // File names in a folder a session will start in (the new-session window's `@`): names only, and not without the token.
      if (!tokenOk(req.headers["x-undivided-token"])) return fail(res, 403, "a valid X-Undivided-Token is required");
      const checked = await checkCwd(url.searchParams.get("cwd"));
      if (checked.error) return fail(res, 400, checked.error);
      return filesRoute(res, { cwd: checked.cwd }, url);
    }
    if (url.pathname === "/api/commands") {
      // A folder's commands (the new-session window's `/`): not for a page that has no token. Nothing is read or started before this.
      if (!tokenOk(req.headers["x-undivided-token"])) return fail(res, 403, "a valid X-Undivided-Token is required");
      const checked = await checkCwd(url.searchParams.get("cwd"));
      if (checked.error) return fail(res, 400, checked.error);
      try {
        return json(res, 200, { commands: await service.commandsIn(checked.cwd) });
      } catch {
        return fail(res, 502, "Undivided could not read the commands of that folder");
      }
    }
    const shellRoute = /^\/api\/sessions\/([^/]+)\/shell(?:\/([^/]+)\/stream)?$/.exec(url.pathname);
    if (shellRoute) {
      // What a command printed: not for a page that has no token. Nothing is looked up before this.
      if (!tokenOk(req.headers["x-undivided-token"])) return fail(res, 403, "a valid X-Undivided-Token is required");
      return shellGet(req, res, shellRoute[1], shellRoute[2]);
    }
    const per = /^\/api\/sessions\/([^/]+)\/(files|file|tree|commands|rewind|claude-ai|changes(?:\/file)?)$/.exec(url.pathname);
    if (per) {
      // File names, their contents, a project's commands and its changes: not for a page that has no token. Nothing is looked up before this.
      if (!tokenOk(req.headers["x-undivided-token"])) return fail(res, 403, "a valid X-Undivided-Token is required");
      const live = service.get(per[1]);
      if (!live) {
        if ((per[2] === "rewind" || per[2] === "claude-ai") && service.isWatching(per[1])) return pastFailure(res, new RunningElsewhere());
        return fail(res, 404, "no such session");
      }
      if (per[2] === "tree" || per[2] === "file") return treeRoute(res, live.cwd, per[2], url);
      if (per[2].startsWith("changes")) return changesRoute(res, live.cwd, per[2] === "changes/file", url);
      if (per[2] === "commands") {
        try {
          return json(res, 200, { commands: await live.commands() });
        } catch (e) {
          if (e instanceof SessionEnded) return fail(res, 409, "the session has ended");
          return fail(res, 502, "Undivided could not read the session's commands");
        }
      }
      if (per[2] === "claude-ai") {
        try {
          return json(res, 200, { ...(lan ? { can: false, why: LAN_WORDS, keys: [] } : await live.claudeAi.check()), agree: AGREE });
        } catch (e) {
          if (e instanceof SessionEnded) return fail(res, 409, "the session has ended");
          return fail(res, 502, "Undivided could not look at whether this session can be connected");
        }
      }
      if (per[2] === "rewind") {
        const to = url.searchParams.get("to");
        if (!to) return fail(res, 400, "to must be the id of a prompt");
        try {
          return json(res, 200, await live.rewindPreview(to));
        } catch (e) {
          if (actFailure(res, e)) return;
          return fail(res, 502, "Undivided could not ask Claude Code what a rewind would change");
        }
      }
      return filesRoute(res, live, url);
    }
    if (url.pathname === "/api/past") {
      const page = pageOf(url.searchParams);
      if (page.error) return fail(res, 400, page.error);
      try {
        return json(res, 200, await service.listPast(page.page));
      } catch (e) {
        return pastFailure(res, e);
      }
    }
    const pastExtra = /^\/api\/past\/([^/]+)\/(stream|tree|file|changes(?:\/file)?)$/.exec(url.pathname);
    if (pastExtra) {
      if (!isSessionId(pastExtra[1])) return fail(res, 400, "that is not a session id");
      try {
        if (pastExtra[2] === "stream") {
          const watch = await service.watch(pastExtra[1]);
          // The reader may have gone while the watch was being set up (its close events have come and will not come again):
          // nothing is subscribed for it, so no listener is left behind. A watch nobody listens to closes by itself.
          if (res.destroyed || res.socket?.destroyed || res.writableEnded) return;
          return stream(req, res, watch);
        }
        const found = await service.findPast(pastExtra[1]);
        if (pastExtra[2] === "tree" || pastExtra[2] === "file") return treeRoute(res, found.cwd, pastExtra[2], url);
        return changesRoute(res, found.cwd, pastExtra[2] === "changes/file", url);
      } catch (e) {
        return pastFailure(res, e);
      }
    }
    const past = /^\/api\/past\/([^/]+)$/.exec(url.pathname);
    if (past) {
      if (!isSessionId(past[1])) return fail(res, 400, "that is not a session id");
      try {
        return json(res, 200, await service.readPast(past[1]));
      } catch (e) {
        return pastFailure(res, e);
      }
    }
    const m = /^\/api\/sessions\/([^/]+)\/stream$/.exec(url.pathname);
    if (m) {
      const live = service.get(m[1]);
      return live ? stream(req, res, live) : fail(res, 404, "no such session");
    }
    // A page is asked for by its plain address: a path the URL parser rewrote (`/%2e%2e/`, `/x/../`) is not one.
    if (req.url.split(/[?#]/)[0] !== url.pathname) return fail(res, 404, "not found");
    if (!url.pathname.startsWith("/api/") && serveStatic(req, res, url)) return;
    return fail(res, 404, "not found");
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (res.headersSent) return res.destroy();
      if (e && typeof e.status === "number") {
        if (e.close) res.setHeader("Connection", "close");
        return fail(res, e.status, e.message);
      }
      fail(res, 500, "internal error");
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  actualPort = server.address().port;
  const names = host === "localhost" ? ["localhost", "127.0.0.1"] : urlHost === "[::1]" ? ["[::1]", "localhost"] : ["127.0.0.1", "localhost"];
  if (!lan && !names.includes(urlHost)) names.push(urlHost); // a loopback address of its own, such as 127.0.0.2: the bound address is ours too
  allowedHosts = new Set(names.flatMap((n) => (actualPort === 80 ? [n, `${n}:80`] : [`${n}:${actualPort}`]))); // a browser leaves out port 80
  allowedOrigins = new Set([...allowedHosts].map((h) => `http://${h}`));

  let closing = null;
  return {
    port: actualPort,
    host,
    origin: `http://${urlHost}:${actualPort}`,
    token,
    instance,
    service,
    shells,
    /** Stops listening, closes every session cleanly (N13) and ends every stream. */
    close() {
      closing ??= (async () => {
        clearInterval(loginWatch);
        const closed = new Promise((resolve) => server.close(() => resolve()));
        await Promise.all([service.shutdown(), shells.closeAll()]);
        for (const c of [...clients]) {
          c.done();
          c.res.end();
        }
        server.closeAllConnections?.();
        await closed;
      })();
      return closing;
    },
  };
}
