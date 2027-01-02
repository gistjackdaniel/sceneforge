# Rig assets

`soma_skin_standard.npz` is `kimodo/assets/skeletons/somaskel77/skin_standard.npz` from NVIDIA Kimodo 1.0.0, licensed under Apache-2.0. It is the SOMA-77 body that Kimodo motions drive. `photo_avatar_rig.py` poses it onto a reconstructed person to give each part of the mesh its SOMA skin weights. [Kimodo](https://github.com/nv-tlabs/kimodo) · [License](https://github.com/nv-tlabs/kimodo/blob/main/LICENSE)

`smplx22_joints.json` holds the 22 SMPL-X body joint positions of `kimodo/assets/skeletons/smplx22/joints.p` from NVIDIA Kimodo 1.0.0, licensed under Apache-2.0, in SMPL-X's zero pose with Y up and the body facing +Z. The joint names and parents follow Kimodo's `SMPLXSkeleton22`. `photo_avatar_smplx.py` aims the converted arms and legs along these bones.
