# RealGen.der

**[Open the two demos](https://gistjackdaniel.github.io/sceneforge/)** · [한국어](https://gistjackdaniel.github.io/sceneforge/ko.html)

RealGen.der edits AI video through the 3D scene behind it. Change an actor's motion or an object, and only the area affected by that edit is regenerated.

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
