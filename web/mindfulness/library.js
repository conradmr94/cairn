// Four short pieces on attention and on working with an agent, written for Undivided. They are reached from the quiet view ("Something to
// read") and opened only by choice: nothing counts them, remembers which was read, or suggests one.
//
//   PIECES: [{ title, text: [paragraph, ...] }]      plain text, no markup
//
// How they are written, for whoever changes one: 150 to 350 words, plain and concrete. No quotations, no teachers named, nothing to believe
// and nothing said about focus or health. They do not tell the reader what they feel: they say what can be looked at, and leave the looking.
// What they say about people is opinion. docs/mindful-development.md is where the published work is named.
export const PIECES = Object.freeze([
  {
    title: "The gap",
    text: [
      "You send the request and the agent begins. It reads a file, then three more, then starts the tests. This will take a few minutes, and for those minutes nothing is asked of you.",
      "The gap tends to fill itself. There is another project in the next window, a message to look at, a phone. It can be hard to say afterwards when the decision to go was made, because often there was no decision. The hand moved, and then you were reading something else.",
      "Going may be the right thing to do. The agent does not need company. But a few minutes is enough to choose with. You could read the code it is about to change, so that you have a view of your own before its version arrives. You could write down what you expect it to find. You could take up the other project, and leave yourself a line here first. You could look out of the window.",
      "If an agent is working now, here is something to try. Stay on this page until you want to leave it. You will not have to arrange that. At some point there will be a pull towards something, sometimes before it is clear what. Leave it alone for a moment and watch what it does. It may grow, or change its mind about where it was going, or stop.",
      "Then go or stay, whichever you like. The one difference is that you were there when it was settled.",
    ],
  },
  {
    title: "Beginning again",
    text: [
      "You are looking at this window and cannot say what you were doing in it. Some time ago you were following something here. Then came a message, or another project, or a thought about dinner, and you were gone.",
      "It is hard to catch attention in the act of leaving. What you can catch is that it has left, and that comes later, sometimes much later. But look at the moment when you do. To see that you were elsewhere, you have to be here. The return has already been made, and it took no effort.",
      "There may be a remark to go with it: you should have stayed, that is the fourth time today. The remark may even be accurate. It is about you, though, and the work is over there on the screen. Following it is one more way of being somewhere else.",
      "So start with what is in front of you. If you left yourself a line, read that first; it was written by someone who knew what was going on. Read the last thing you asked for. Read the last thing the agent said, and look at what it changed. Then see whether the request still says what you want. After an hour away it sometimes does not, and it is easier to see that now than it was then.",
      "Then do the next thing. It can be small: open the file, run the test, answer the question that has been waiting. You may be gone again in ten minutes. When you notice, do this.",
    ],
  },
  {
    title: "Yes",
    text: [
      "The agent wants to run a command. It wanted to run one a minute ago, and one before that, and both were fine. This one is probably fine too.",
      "Look at how the answer gets made. With the first request of the day you may have read the command, worked out what it would touch, and then said yes. With the twentieth it is possible to recognise the general shape, file it with the usual ones, and press the key. Both end in the same yes. From the inside they can be hard to tell apart, because a skipped step leaves nothing behind to notice.",
      "There is a way to check. Before you answer, say what will be different afterwards, in your own words and not in the agent's. These nine lines will be gone. This package will be installed, and its install script will run. This branch will be pushed, and other people will have it. If you can say it, answer. If you cannot, you have not read it yet, and that takes a few seconds to put right.",
      "Not every request deserves this. If you have allowed the same test command thirty times and would allow it thirty times more, let the tool stop asking. Keep the questions for what you would want to be asked about: what deletes, what installs, what leaves this computer.",
      "And no is an ordinary answer. Say why, or say what you would like instead, and the agent goes on from there. Until you answer, the thing has not happened. The request will wait while you read it.",
    ],
  },
  {
    title: "Fluent",
    text: [
      "The agent says it has found the bug. It names the function, describes how two calls can overlap, and explains why the new version cannot let them. It reads like a note from a colleague who has understood the problem.",
      "It may well be right. What you have so far, though, is a good paragraph. When a person explains something clearly, that is some reason to think they understand it, because clear explanations are hard to write without understanding. A language model can write one either way. The sentences may be excellent, and what that tells you about is the sentences.",
      "So there is a small question worth asking when you find that you agree: what convinced me? Perhaps you read the changed lines and followed them. Perhaps a test failed before and passes now, and you looked at what it tests. Or perhaps the summary was tidy, it ended with the words \"all tests pass\", and it was late. Any of these can produce the same nod.",
      "None of this calls for suspicion. Someone who doubts every reply is not reading either; they have only settled on a different answer in advance.",
      "One thing you can do is say what you expect to find in the change before you open it. Then open it. Where the two agree, you have understood something. Where they differ, the agent did something you had not pictured, or your picture was wrong, and either is good to know before the change is in.",
      "Sometimes you will take its word. For a script you will run once and delete, that may be all it needs. Then you know that it is its word you are taking.",
    ],
  },
]);
