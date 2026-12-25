# Mindful development

This is a guide to working with AI coding agents without losing track of what you are doing. You do not need Undivided, or any other app, to use it.

Where a statement rests on published work, the work is named, and the full list is in the [references](references.md). That work was read mostly at abstract level, and none of it studied people working with coding agents. Everything else here is opinion. Try it, and keep what turns out to be true for you.

## What the work has become

You used to write the code. Now you describe what you want, and something else writes it while you wait. A few minutes later it is finished, or it has a question, or it wants permission to run a command. Each of those is quick to deal with. So you start a second agent to use the waiting, and then a third.

By the afternoon there are six. One is done, though you have not read what it did. One has been waiting for an answer for twenty minutes. You are in the fourth, trying to remember what you asked it. Nothing has gone wrong. Every step was reasonable. And it may be some time since you gave any one thing your full attention.

The parts of the job that are left to you are deciding what is wanted, judging whether you got it, and saying yes or no to what happens on your computer. All three are made of attention. The typing was not where the care was, but it did keep you near the code while the care happened. Now nothing keeps you there unless you do.

## What "mindful" means here

It means knowing where your attention is while you work.

That is a plain skill, and the main thing you learn from practising it is that attention goes off without asking. You mean to read a diff, and some way down you find that you have been thinking about something else. Research on mind wandering describes the same thing: people are aware only some of the time that their mind has wandered (Schooler et al., 2011).

So the practice cannot be to hold attention still. It is to notice that it has gone, and to begin again. The noticing may come after ten seconds or after an hour. Either way it is the useful part, and there is nothing to make up for. A scolding is one more thing to think about that is not the work.

This has nothing to do with being relaxed. You can be mindful of a production incident. There is nothing to believe, and nothing to buy.

## Where attention goes

Some of what is known, from work that has nothing to do with agents:

- **It does not move cleanly.** When people switch from one task to another, part of their attention can stay with the first, and they do worse on the second. It is harder to leave a task that is unfinished (Leroy, 2009).
- **Being interrupted has a cost even when the work gets done.** In one study, people who were interrupted finished faster, and reported more stress, frustration, effort and time pressure (Mark et al., 2008).
- **A notification is enough.** In a lab task that needed attention, receiving a phone notification made people do worse, though they never touched the phone (Stothart et al., 2015).
- **The moment matters.** Interruptions at a natural break in a task were less annoying and frustrating than the same ones at other times (Adamczyk & Bailey, 2004).
- **An unfinished thing asks less of you once it has a plan.** Unfulfilled goals intruded on people's next task. Making a specific plan for them took that effect away (Masicampo & Baumeister, 2011).

The rest of this guide is what we make of that. We know of no test of the practice itself.

## One thing at a time, with six agents

The two numbers count different things. Six agents can run at once. You can read one diff at a time. Trouble starts when the first number is taken for the second.

It is hard for good reasons:

- **Starting is cheap and finishing is not.** A request takes a minute to write. Reading what came back properly can take half an hour. Each new agent feels like progress when you start it, and arrives later as something to read.
- **The waits are the wrong length.** Three minutes is too long to sit through and too short for anything else, so it goes to whatever is nearest.
- **They all finish when they like.** Nothing in the arrangement cares that you were in the middle of a thought.
- **Not looking has a price too.** An agent that has been waiting for you all this time is a waste, so you check. If you cannot trust that you would be told, you check often. When 30 people turned their phone notifications off for a day they felt less distracted, and some of them worried about not answering as quickly as others expected (Pielot & Rello, 2017).

What follows from this:

1. **Count what you will have to read, and let that set the number.** If you will not read the fourth result properly today, starting the fourth agent mostly produces a debt. Some days the right number is one.
2. **Have one in front.** The others may run. Only one is what you are doing now, and you should be able to say which.
3. **Let only a real question interrupt you.** "I need an answer" is worth a signal. "I have finished", "I am reading a file" and "here is a summary" can wait until you look.
4. **Make that signal trustworthy, then stop checking.** Find out exactly how you will be told, and see it work once. Silence is only restful if it means something.

## Arriving

Before you type anything into a project, take a few seconds to find out where you are.

- What did you last ask for here, and how did it end?
- Did you leave yourself a note? Read it before the transcript.
- What is the one thing you are here to do now? Say it in a line, and put it where you can see it. "Get the import to handle an empty file" is a good one. "Work on the importer" is not, because you will never know that you are done.

The line is for later, when the agent has suggested four sensible improvements and you are deep in the third. Look at it then. You may still choose to go on. The point is to choose.

## Waiting

The agent is working and nothing is asked of you. Decide what this gap is for. Good uses, roughly in order of how near they are to the work:

- Read the code that is about to change, so that you have your own view of it first.
- Write down what you expect the agent to do. Later you can compare.
- Do something small that ends by itself.
- Go to another project on purpose, after leaving a line here.
- Get up. The agent does not need watching.

What the gap is poor at is another long piece of work, because you will be called back in the middle of it. If you want to do something long, give the agent something long to do as well, and set it up so that it does not need you.

You will often find that the gap has already been spent, on something nobody chose. That is ordinary. Notice it, and begin again.

## Reading before allowing

An agent asks permission before it does certain things. That is one of the places where your judgement counts most, and the question arrives over and over in the same shape, which is how questions stop being read.

There is related evidence. Clinicians became less likely to accept alerts as they received more of them, especially repeated ones (Ancker et al., 2017). A review of how people use automated aids found that people miss the aid's errors and check less than they should, that experts do it too, and that training and instructions do not prevent it (Parasuraman & Manzey, 2010). The picture is not hopeless: a very large study of browser warnings found that many were heeded, and that it differed greatly from one kind of warning to another (Akhawe & Felt, 2013). So good intentions are probably not enough, and how and how often you are asked is worth changing.

**Ask less.** Let the things you would always allow run without a question: reading files, running the tests. Be narrow about it. Allowing `npm test` is one decision, and allowing every command that starts with `npm` is a much larger one.

**Then read every question that is left.** Before you answer, say what will be different afterwards, in your own words. The agent's description of a command is a claim about the command. Read the command. These deserve a slower look:

- anything that deletes or overwrites, and whether you could get it back;
- anything that installs, because installing usually means running somebody else's code;
- anything that leaves your computer: a push, a deploy, a message, an upload;
- anything you do not understand. "What does this flag do?" is a good answer to a request.

**Say no easily.** A no with a reason is often the best instruction you give all day.

**Read the result as well.** Permission covers one step. Whether the work is right is a separate question, and the agent's closing summary does not settle it. Look at the diff. If a test is the evidence, look at what the test tests. When you find yourself convinced, check what did it: something you verified, or the way it was put.

If you know that you are not going to read, say so to yourself and choose a setting that is honest about it: a container, or a machine with nothing on it that matters. That is a sound way to work. Pressing yes forty times without reading has the same risk, and forty interruptions as well.

## Leaving

Leaving well takes less than a minute, and it is for the next thing as much as for this one.

- Where does it stand: working, waiting for you, finished, stopped? If you do not know, look.
- What comes next? Write one line, specific enough to act on. "Check that the March file has all its rows, then merge" will do.
- Then go.

The line is the part with some evidence behind it. A specific plan for something unfinished stopped it from intruding on the next task (Masicampo & Baumeister, 2011), and in a well-known model of memory for goals, a cue is what brings a suspended one back (Altmann & Trafton, 2002).

At the end of the day do the same for everything you touched. An agent does not get tired, so the work no longer tells you when to stop. There will always be one more message you could send. Write down where each thing stands, and stop there.

## Beginning again

You will lose the thread, today and every day. This is what to do when you see that you have:

1. Read your own line, if you left one.
2. Read the last thing you asked for, and the last thing that came back.
3. Ask whether the request is still what you want.
4. Do one small next thing.

Leave out the part where you work out how long you were gone and what that says about you.

The same goes for a session that has lost its way. Some conversations have been corrected so many times that nobody could say what the task is any more, you included. Stop, write down what you now know you want, and start a new one with that. What you learned is not lost, and it usually fits in a paragraph.

## Several projects, honestly

Many people have to keep several projects moving, and "just do one thing" is no help to them. This is a way to do it that does not pretend.

**Know which kind of day it is.** Sometimes you are building one thing. Sometimes you are looking after several, and moving between them is the job. Both are real work. What wears badly is doing the second while telling yourself it is the first.

**Keep one list, outside your head.** For each project: where it stands, and your line for next time. It should answer "does anything need me?" in one look. A text file is enough.

**Finish the visit.** When you go into a project, stay until you can leave it properly: the question answered, the result read, or the next request sent, and a line written. A visit can take two minutes. Six complete visits are a different afternoon from six half-visits done three times each.

**Answer the one that waits, then read the one that is done, then start something new.** Most of the pull is towards the new thing.

**Give the ones in the background work that suits it.** Clear, checkable, and easy to throw away. Keep the thing you are still thinking about for the front.

**Say the true state out loud.** "Three are running, one is waiting, and I have not read two of them." If you would not want to say that sentence to a colleague, it is time to stop starting things.

## What this does not claim

- That it makes you faster. It may well start fewer agents.
- That it improves your focus or your health, or treats anything. If the work is making you ill, a way of working is not the remedy.
- That it has been tested. The studies named here were done on other tasks, most of them in a lab. Applying them to agents is our guess. How strong they are is said at the end of the [references](references.md#how-strong-the-evidence-is).
- That popular shortcuts work. Some were checked for this project and left out because they did not hold up, among them the "23 minutes to refocus" figure, music for focus, nature scenes on a screen, and brief mindfulness exercises improving attention.
- That agents are bad for you, or that working with many at once is wrong.

## Undivided

[Undivided](../README.md) is an interface for Claude Code built around this practice. It shows one project at a time, says in words what the agent is doing, interrupts only when you are needed, and keeps the lines you write for yourself. It can make the practice easier to remember. It cannot do any of it for you, and a terminal and a text file will take you most of the way.
