/** Only what the 3D views use, so three.js is tree-shaken. Loaded with a dynamic import (Scene3D). */
export {
  AmbientLight, BoxGeometry, BufferGeometry, CanvasTexture, DirectionalLight, DoubleSide, Float32BufferAttribute, GridHelper, Group,
  Mesh, MeshLambertMaterial, PerspectiveCamera, Raycaster, Scene, SphereGeometry, Sprite, SpriteMaterial, Vector2, WebGLRenderer,
} from 'three';
export { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
