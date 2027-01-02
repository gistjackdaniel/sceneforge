# RealGen.der

**[Open the live demo](https://gistjackdaniel.github.io/sceneforge/)** · [한국어 데모](https://gistjackdaniel.github.io/sceneforge/ko.html)

RealGen.der edits AI video through the 3D scene behind it. Change an actor's motion or an object, and only the area affected by that edit is regenerated.

[![Pixels changed by the same edit: 0.03% outside the edit area with RealGen.der, 51.1% when the whole frame is regenerated](apps/demo/readme.png)](https://gistjackdaniel.github.io/sceneforge/)

Orange marks pixels that changed when the man's motion went from a bow to a wave. These numbers come from one shot, generated once per method. The demo lists what has and has not been tested.

## In this repository

- [`apps/demo`](apps/demo): the demo page
- [`apps/editor`](apps/editor): the 3D scene editor. Current development is on [`feat/shot-record`](https://github.com/gistjackdaniel/sceneforge/tree/feat/shot-record).
- [`docs`](docs): design and research notes, in Korean

## Contact

Made by the SceneForge team. ryujuhyeongg@gmail.com
