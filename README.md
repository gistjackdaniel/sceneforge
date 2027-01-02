# RealGen.der

**[Open the demos](https://gistjackdaniel.github.io/sceneforge/)** · [한국어](https://gistjackdaniel.github.io/sceneforge/ko.html)

RealGen.der makes and edits AI video through the 3D scene behind it. You decide who stands where, how they move and where the camera is before the video is generated. When you change something later, only the area affected by that change is regenerated.

## From an empty screen to one shot

[![Highlights of the film: a sentence becomes three model sheets, the sheets become a 3D room with an actor and a prop, five cameras run in that room, and the finished cut plays beside its 3D proxy](apps/demo/readme-first-shot.webp)](https://gistjackdaniel.github.io/sceneforge/media/first-shot-en.mp4)

These are highlights. **[Watch the whole film with music (3:57)](https://gistjackdaniel.github.io/sceneforge/media/first-shot-en.mp4)** · [한국어 영상 (3:57)](https://gistjackdaniel.github.io/sceneforge/media/first-shot-ko.mp4)

One director and two AI teams make a 5-second shot from a single sentence:

1. **References.** The GEN Reference Team writes a sheet for the place, the prop and the character. The AI Shot Generation Team says what would go wrong on screen, and then the sheets are drawn. You can send any of them back with a note.
2. **World and 3D proxy.** The sheets become a room a camera can move through, an actor with a skeleton and an object. The team proposes where they stand and how they move, and you allow it.
3. **Direction.** You write what the audience should feel and pick one of five cameras set up in that room. You write what happens, the teams argue over the look, and you keep the ideas you want.
4. **The cut.** The video model gets the sheets, the proxy and what you decided.
5. **Fix and finish.** Cleanup compares the cut with the proxy. Change one phrase, and only the actor is generated again. Then the cut is graded and mastered.

The film plays back a real run of 2 January 2027 with the waits shortened. It is one shot, made with Claude and one RTX 5080. The browser demos below need neither. The references desk in the film is not in `main` yet.

## Edit a finished video

[![The approved clip and the edited clip playing side by side. The man's bow becomes a wave, and the woman and the room stay the same](apps/demo/readme-edit.webp)](https://gistjackdaniel.github.io/sceneforge/)

[![Pixels changed by the same edit: 0.03% outside the edit area with RealGen.der, 51.1% when the whole frame is regenerated](apps/demo/readme.png)](https://gistjackdaniel.github.io/sceneforge/)

Orange marks pixels that changed when the man's motion went from a bow to a wave. These numbers come from one shot, generated once per method. The demo lists what has and has not been tested.

## Direct a new shot with two AI teams

[![Highlights of the film: the director writes what the audience should feel, the two teams argue over one light, and the finished shot appears beside its 3D proxy](apps/demo/readme-crew-room.webp)](https://gistjackdaniel.github.io/sceneforge/media/crew-room-en.mp4)

These are highlights. **[Watch the whole film with music (2:44)](https://gistjackdaniel.github.io/sceneforge/media/crew-room-en.mp4)** · [한국어 영상 (2:30)](https://gistjackdaniel.github.io/sceneforge/media/crew-room-ko.mp4) · [Try the crew room in the browser](https://gistjackdaniel.github.io/sceneforge/crew-room/?lang=en&from=start)

The crew room replays one recorded meeting and the shot made from it, so it needs no AI account and no GPU. The shot left out a shadow, a breath and a sound the teams had asked for.

## In this repository

- [`apps/demo`](apps/demo): the demo site
- [`apps/editor`](apps/editor): the 3D scene editor and its crew room
- [`docs`](docs): design and research notes, in Korean

## Contact

Made by the SceneForge team. ryujuhyeongg@gmail.com
