# AI controls on the video window — EYE, CHIP, TRACK, class list, heat

This page shows how the webclient AI controls look and what they send. Use
it to recognize the state of a unit on the real video. The pictures use
**fake camera images** (drawn shapes, not photos). To make them again, run:

    python3 wiki/images/ai_scenarios/make_ai_scenarios.py

The rules for the code are in `.agents/wiki/agents_ai_controls.md`.

## Where the controls are

The tool bar is **above** the video. The tracker group is, in this order:

| Icon | Component | What a click does |
|---|---|---|
| **TRACK** | `jsc_ctrl_tracker_button.jsx` | starts or pauses `de_tracker` |
| **CHIP** (AI driver) | `jsc_ctrl_tracker_button.jsx` | toggles `ai_priority` in `de_tracker`; with the EYE off it starts the detection first |
| **EYE** | `jsc_ctrl_tracker_ai_list.jsx` | starts or stops the `de_perceive` detection |
| **list** (arrow) | `jsc_ctrl_tracker_ai_list.jsx` | opens the class list |

The **thermometer** is on the unit bar (`jsc_ctrl_unit_main_bar.jsx`). It
shows only when the unit has a real heat reading: a phone battery
temperature, or a `de_perceive` heat level 0–6. A Linux unit reports level
-1 and gets no thermometer.

## The colours

| Icon | Grey | White | Yellow | Red / Green |
|---|---|---|---|---|
| EYE | no AI module runs, or heat hold | detection off | detection on, nothing from the list in view | red: a listed class is found |
| CHIP | no AI module, no tracker, or EYE off | AI driver off | waits for the unit reply | green: AI driver on |
| TRACK | no tracker module (or tracker fixed to another camera) | idle | searching | red: target locked |
| thermometer | — | — | level 2–3 (moderate, severe) | red: level 4+ or AI paused; green: level 0–1 |

The heat levels are: 0 none, 1 light, 2 moderate, 3 severe, 4 critical,
5 emergency, 6 shutdown.

## Typical scenarios

### 1. The EYE is on, and nothing from the list is in view

The list is `cat`. The car gets no box, because it is not in the list.

![EYE yellow, no box](images/ai_scenarios/ai_01_watch.svg)

### 2. A class from the list is found

The EYE goes red. The green dashed box is the AI result.

![EYE red, AI box on the cat](images/ai_scenarios/ai_02_detect.svg)

### 3. The CHIP is green: the AI drives the tracker

The tracker locks on the AI target (red box), and TRACK goes red.
`de_tracker` saves `ai_priority` in `de_tracker.local`, so the CHIP stays
green after a restart.

![CHIP green, tracker box on the AI target](images/ai_scenarios/ai_03_chip_drive.svg)

### 4. Make a short class list with "unselect all"

An empty class list on the unit means **every class**. Thus the webclient
never sends an empty list.

1. Open the class list.
2. Click **unselect all**. The ticks go away, and the web sends
   `{detecting:false}`. The EYE goes white, and the CHIP goes grey.
3. Tick one class. The web sends only that class (`{classes:["cat"]}`), and
   the unit starts the detection again.
4. Tick more classes if necessary.

If you remove the last tick, the web sends `{detecting:false}`. It does not
send `{classes:[]}`.

![unselect all: no ticks, EYE white, CHIP grey](images/ai_scenarios/ai_04_unselect_all.svg)

### 5. Heat hold

The heat governor of `de_perceive` paused the AI. The EYE is grey, and its
tooltip shows `thermal hold (critical)`. The list shows
`thermal governor: on - thermal hold (critical)`. No box shows, because no
frames are processed.

![heat hold: EYE grey, thermometer red](images/ai_scenarios/ai_05_heat_hold.svg)

### 6. No AI module runs

The EYE and the CHIP are grey: `unavailable - no AI module runs`. The web
does not use the last state of a stopped module. Manual tracking with TRACK
still works.

![no AI module: EYE grey, CHIP grey](images/ai_scenarios/ai_06_no_module.svg)

## The class list menu

| Item | Sends | Result |
|---|---|---|
| search classes | nothing | filters the list on the page |
| unselect all | `{detecting:false}` | no ticks until you tick a class |
| select all | `{classes:[all]}` | every class |
| reset to default | `perceive.restore` | the unit applies its config default (on a phone: FIRST START) and removes its saved state |
| a class tick | `{classes:[the new list]}` | the unit detects only those classes |
| the last tick off | `{detecting:false}` | detection stops |
| thermal governor: on/off | `{thermal_enabled:bool}` | off: full rate, never pauses (the device gets hotter) |

All items send `perceive.configure` (or `perceive.restore`) to the perceive
member that owns the list (`perceive` or `perceive_<cam>`).

## The heat governor

When the governor is on, `de_perceive` slows the AI as the heat level goes
up: level 0–1 every frame, level 2 one frame in 2, level 3 one frame in 3,
level 4+ one frame in 4. At the pause level (Critical, Emergency or Never)
the AI stops until the device is cooler. With Never, it stays at one frame
in 4.

Change the pause level in the thermometer menu (**pause AI at**) or on the
phone (**HEAT PAUSE** on the Demo tab).

## Saved state on the unit

`de_perceive` saves the last detection on/off and class list from the web
in `de_perceive.local`. At the next start the saved state wins over the
config default (`auto_enable_detection`, `auto_enable_classes`). Thus a list
that the web selected stays after a restart. Two actions remove the saved
state:

- **reset to default** in the class list;
- on an Andruav phone, a change of **FIRST START** (or OK in its class
  list) on the Demo tab.
