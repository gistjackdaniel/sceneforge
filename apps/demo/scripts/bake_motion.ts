import {readFileSync,writeFileSync} from "node:fs";
import {Bone,Object3D,Quaternion,Vector3} from "three";
import {bindSomaRig,applySomaFrame} from "@ed/presentation/scene/somaRetarget";
import {sampleSomaMotion,somaJointPose} from "@ed/domain/sceneAuthoring/somaMotion";
import {placeSomaSample} from "@ed/domain/sceneAuthoring/sampleTimelineMotion";
const ED=process.argv[2],OUT=process.argv[3],FPS=16,N=128;
const scale={a:1.72/0.876051,b:1.72/0.878107} as const;
const json=(p:string)=>{const b=readFileSync(p);return JSON.parse(b.subarray(20,20+b.readUInt32LE(12)).toString())};
const out:any={fps:FPS,frames:N,actors:{}};
for(const [a,clips] of [["a",["wave"]],["b",["bow-after-30f","wave"]]] as const){
  const g=json(`${ED}/public/meshes/photoreal/actor-${a}.glb`);
  const joints=new Set<number>(g.skins[0].joints);
  const nodes=g.nodes.map((n:any,i:number)=>{const o=joints.has(i)?new Bone():new Object3D();o.name=n.name??"";if(n.translation)o.position.fromArray(n.translation);if(n.rotation)o.quaternion.fromArray(n.rotation);if(n.scale)o.scale.fromArray(n.scale);return o});
  g.nodes.forEach((n:any,i:number)=>n.children?.forEach((c:number)=>nodes[i].add(nodes[c])));
  const root=new Object3D();g.scenes[0].nodes.forEach((i:number)=>root.add(nodes[i]));
  const rest=nodes.map((n:any)=>[n.position.clone(),n.quaternion.clone()]);
  const rig=bindSomaRig(root);
  const entry:any={scale:scale[a],bones:rig.joints.map(j=>j.bone.name),clips:{}};
  for(const c of clips){
    const m=JSON.parse(readFileSync(`${ED}/public/motions/eval-${c}.json`,"utf8"));
    const q:number[]=[],r:number[]=[];
    for(let f=0;f<N;f++){
      nodes.forEach((n:any,i:number)=>{n.position.copy(rest[i][0]);n.quaternion.copy(rest[i][1])});root.updateWorldMatrix(true,true);
      const s=sampleSomaMotion(m,f/FPS);
      const placed:any=placeSomaSample({position:[0,0,0],rotationEuler:[0,0,0],scale:[scale[a],scale[a],scale[a]]} as any,m,s);
      if(f===0||f===48)console.log(a,c,f,placed.position,placed.rotation);
      applySomaFrame(rig,placed.source.motion,placed.source.sample);
      rig.joints.forEach(j=>q.push(...j.bone.quaternion.toArray().map(v=>Math.round(v*32767))));
      r.push(...placed.position.map((v:number)=>Math.round(v*1e4)/1e4),...placed.rotation.map((v:number)=>Math.round(v*1e5)/1e5));
      if(rig.joints.some(j=>j.ankle))throw Error("ankle positions need baking");
    }
    entry.clips[c.startsWith("bow")?"bow":"wave"]={q:Buffer.from(new Int16Array(q).buffer).toString("base64"),root:r};
  }
  out.actors[a]=entry;
}
writeFileSync(OUT,JSON.stringify(out));
