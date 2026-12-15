// 흑백 스튜디오 환경: 커다란 흰 소프트박스 2개(왼쪽 위, 오른쪽 뒤)와 검은 바닥만 있는 방을 코드로 만들고
// PMREM 으로 반사 지도를 굽는다. 외부 HDRI는 받지 않는다. 크롬은 주변을 비추는 재질이라 무엇이 비치는지가 곧 질감이다.
import {
  BackSide,
  BoxGeometry,
  Color,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  type Texture,
  type WebGLRenderer,
} from 'three';

function panel(w: number, h: number, intensity: number) {
  const m = new MeshBasicMaterial({ color: new Color(intensity, intensity, intensity) });
  return new Mesh(new PlaneGeometry(w, h), m);
}

export function buildStudio(renderer: WebGLRenderer): Texture {
  const scene = new Scene();
  // 아주 어두운 회색 방(완전한 검정이면 형태가 읽히지 않는다)
  const room = new Mesh(new BoxGeometry(40, 40, 40), new MeshBasicMaterial({ color: new Color(0.018, 0.018, 0.018), side: BackSide }));
  scene.add(room);
  // 검은 바닥
  const floor = panel(40, 40, 0);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -12;
  scene.add(floor);
  // 소프트박스 1: 왼쪽 위 앞 — 이마·광대에 넓은 하이라이트
  const key = panel(14, 9, 5.5);
  key.position.set(-11, 10, 9);
  key.lookAt(0, 0, 0);
  scene.add(key);
  // 소프트박스 2: 오른쪽 뒤 — 뒤통수·귀 윤곽에 길게 맺히는 띠
  const back = panel(6, 20, 4);
  back.position.set(13, 3, -9);
  back.lookAt(0, 0, 0);
  scene.add(back);
  // 정면 아래에서 아주 약한 반사판(턱 밑이 완전히 죽지 않게)
  const bounce = panel(18, 4, 0.35);
  bounce.position.set(0, -9, 10);
  bounce.lookAt(0, 0, 0);
  scene.add(bounce);

  const pmrem = new PMREMGenerator(renderer);
  const rt = pmrem.fromScene(scene, 0.02);
  pmrem.dispose();
  scene.traverse((o) => {
    if (o instanceof Mesh) {
      o.geometry.dispose();
      (o.material as MeshBasicMaterial).dispose();
    }
  });
  return rt.texture;
}
