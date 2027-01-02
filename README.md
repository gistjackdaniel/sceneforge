# RealGen.der

**[Open the two demos](https://gistjackdaniel.github.io/sceneforge/)** · [한국어](https://gistjackdaniel.github.io/sceneforge/ko.html)

RealGen.der edits AI video through the 3D scene behind it. Change an actor's motion or an object, and only the area affected by that edit is regenerated.

[![Pixels changed by the same edit: 0.03% outside the edit area with RealGen.der, 51.1% when the whole frame is regenerated](apps/demo/readme.png)](https://gistjackdaniel.github.io/sceneforge/)

Orange marks pixels that changed when the man's motion went from a bow to a wave. These numbers come from one shot, generated once per method. The demo lists what has and has not been tested.

The second demo is the crew room, where a director works out a new shot with two AI teams. [Try it in the browser](https://gistjackdaniel.github.io/sceneforge/crew-room/?lang=en&from=start) or [watch the film](artifacts/crew-room/crew-room-demo-en.mp4). It replays a recorded meeting, so it needs no AI account and no GPU.

## In this repository

- [`apps/demo`](apps/demo): the demo site
- [`apps/editor`](apps/editor): the 3D scene editor and its crew room
- [`docs`](docs): design and research notes, in Korean

## Contact

Made by the SceneForge team. ryujuhyeongg@gmail.com
