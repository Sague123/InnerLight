/**
 * Навигация во вьюпорте, как в Unreal:
 * ПКМ + мышь — смотреть, ПКМ + WASD — лететь, Q/E — вниз/вверх, Shift — быстрее, колесо во время полёта — скорость;
 * Alt + ЛКМ — орбита вокруг точки, Alt + ПКМ — приблизить/отдалить, средняя кнопка — сдвиг, колесо — к точке и от неё.
 * ЛКМ без Alt не трогается — это выбор и гизмо.
 */
import * as THREE from 'three';
import { allWindows } from '../host-windows.js';

type Mode = 'fly' | 'orbit' | 'dolly' | 'pan' | null;
const FLY_KEYS: Record<string, [number, number, number]> = {
  KeyW: [0, 0, -1], KeyS: [0, 0, 1], KeyA: [-1, 0, 0], KeyD: [1, 0, 0], KeyQ: [0, -1, 0], KeyE: [0, 1, 0],
  ArrowUp: [0, 0, -1], ArrowDown: [0, 0, 1], ArrowLeft: [-1, 0, 0], ArrowRight: [1, 0, 0],
};

export class NavControls {
  enabled = true;
  /** Скорость полёта, единиц в секунду. */
  speed = 4;
  /** Точка, вокруг которой орбита и к которой зум. */
  readonly pivot = new THREE.Vector3();
  /** Вызывается при любом движении камеры (пилот пишет её в камеру шота). */
  onChange: (() => void) | null = null;
  /** Жест начат / закончен (пилот: на конце — записать). */
  onStart: (() => void) | null = null;
  onEnd: (() => void) | null = null;
  mode: Mode = null;
  #keys = new Set<string>();
  #shift = false;
  #yaw = 0;
  #pitch = 0;
  #anim: { p0: THREE.Vector3; p1: THREE.Vector3; q0: THREE.Quaternion; q1: THREE.Quaternion; pivot: THREE.Vector3; t0: number; dur: number } | null = null;
  #last = performance.now();

  constructor(readonly camera: THREE.PerspectiveCamera, readonly el: HTMLElement) {
    this.pivot.set(0, 0, 0);
    this.syncAngles();
    el.addEventListener('pointerdown', this.#down);
    el.addEventListener('wheel', this.#wheel, { passive: false });
    el.addEventListener('contextmenu', this.#menu);
    allWindows.addEventListener('keydown', this.#key, true);
    allWindows.addEventListener('keyup', this.#keyUp, true);
  }

  dispose() {
    this.el.removeEventListener('pointerdown', this.#down);
    this.el.removeEventListener('wheel', this.#wheel);
    this.el.removeEventListener('contextmenu', this.#menu);
    allWindows.removeEventListener('keydown', this.#key, true);
    allWindows.removeEventListener('keyup', this.#keyUp, true);
  }

  /** Углы обзора — из текущего положения камеры (после lookAt или анимации). */
  syncAngles() {
    const e = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
    this.#yaw = e.y;
    this.#pitch = e.x;
  }

  /** Поставить камеру: где и куда смотрит. */
  set(position: THREE.Vector3, target: THREE.Vector3) {
    this.camera.position.copy(position);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(target);
    this.camera.updateMatrixWorld();
    this.pivot.copy(target);
    this.syncAngles();
  }

  /** Плавно подлететь, чтобы сфера (центр, радиус) была в кадре; направление взгляда сохраняется. */
  focus(center: THREE.Vector3, radius: number, dur = 0.35) {
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = Math.max(0.3, (Math.max(radius, 0.05) / Math.sin(fov / 2)) * 1.15);
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    this.#flyTo(center.clone().addScaledVector(dir, -dist), center, dur);
  }

  /** Плавно смотреть вдоль оси (куб осей): камера на том же расстоянии от точки. */
  lookAlong(axis: THREE.Vector3, dur = 0.35) {
    const dist = Math.max(1, this.camera.position.distanceTo(this.pivot));
    const pos = this.pivot.clone().addScaledVector(axis.clone().normalize(), -dist);
    this.#flyTo(pos, this.pivot.clone(), dur);
  }

  #flyTo(pos: THREE.Vector3, target: THREE.Vector3, dur: number) {
    const m = new THREE.Matrix4().lookAt(pos, target, Math.abs(pos.clone().sub(target).normalize().y) > 0.999 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0));
    const q1 = new THREE.Quaternion().setFromRotationMatrix(m);
    this.#anim = { p0: this.camera.position.clone(), p1: pos, q0: this.camera.quaternion.clone(), q1, pivot: target.clone(), t0: performance.now(), dur: dur * 1000 };
    this.pivot.copy(target);
  }

  get animating() { return !!this.#anim; }

  /** Каждый кадр: полёт по клавишам и анимация подлёта. true — камера сдвинулась. */
  update(): boolean {
    const now = performance.now(), dt = Math.min(0.1, (now - this.#last) / 1000);
    this.#last = now;
    let moved = false;
    if (this.#anim) {
      const a = this.#anim, u = Math.min(1, (now - a.t0) / a.dur), e = 1 - (1 - u) ** 3;
      this.camera.position.lerpVectors(a.p0, a.p1, e);
      this.camera.quaternion.slerpQuaternions(a.q0, a.q1, e);
      this.camera.updateMatrixWorld();
      if (u >= 1) { this.#anim = null; this.syncAngles(); }
      moved = true;
    }
    if (this.mode === 'fly' && this.#keys.size) {
      const v = new THREE.Vector3();
      for (const k of this.#keys) { const d = FLY_KEYS[k]; if (d) v.add(new THREE.Vector3(...d)); }
      if (v.lengthSq() > 0) {
        v.normalize().multiplyScalar(this.speed * (this.#shift ? 3 : 1) * dt);
        // вверх/вниз — по миру, остальное — по взгляду
        const up = v.y;
        v.y = 0;
        v.applyQuaternion(this.camera.quaternion);
        v.y += up;
        this.camera.position.add(v);
        this.pivot.add(v);
        this.camera.updateMatrixWorld();
        moved = true;
      }
    }
    if (moved) this.onChange?.();
    return moved;
  }

  #applyAngles() {
    this.camera.quaternion.setFromEuler(new THREE.Euler(this.#pitch, this.#yaw, 0, 'YXZ'));
    this.camera.updateMatrixWorld();
  }

  #down = (e: PointerEvent) => {
    if (!this.enabled) return;
    let mode: Mode = null;
    // на Mac без мыши: ⌃+клик — как правая кнопка, ⌥⇧+клик — как средняя
    const right = e.button === 2 || (e.button === 0 && e.ctrlKey && navigator.platform.startsWith('Mac'));
    if (right) mode = e.altKey ? 'dolly' : 'fly';
    else if (e.button === 1 || (e.button === 0 && e.altKey && e.shiftKey)) mode = 'pan';
    else if (e.button === 0 && e.altKey) mode = 'orbit';
    if (!mode) return;
    e.preventDefault();
    e.stopPropagation();
    this.#anim = null;
    this.mode = mode;
    this.syncAngles();
    if (mode === 'fly') {
      // точка орбиты после полёта — впереди на прежнем расстоянии
      this.#keys.clear();
    }
    this.el.setPointerCapture(e.pointerId);
    this.onStart?.();
    const move = (ev: PointerEvent) => this.#drag(ev.movementX, ev.movementY);
    const up = (ev: PointerEvent) => {
      this.el.removeEventListener('pointermove', move);
      this.el.removeEventListener('pointerup', up);
      try { this.el.releasePointerCapture(ev.pointerId); } catch { /* уже отпущен */ }
      if (this.mode === 'fly') {
        const dir = new THREE.Vector3();
        this.camera.getWorldDirection(dir);
        const d = Math.max(1, this.pivot.distanceTo(this.camera.position));
        this.pivot.copy(this.camera.position).addScaledVector(dir, d);
      }
      this.mode = null;
      this.#keys.clear();
      this.onEnd?.();
    };
    this.el.addEventListener('pointermove', move);
    this.el.addEventListener('pointerup', up);
  };

  #drag(dx: number, dy: number) {
    const cam = this.camera;
    if (this.mode === 'fly') {
      this.#yaw -= dx * 0.0035;
      this.#pitch = THREE.MathUtils.clamp(this.#pitch - dy * 0.0035, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);
      this.#applyAngles();
    } else if (this.mode === 'orbit') {
      const off = cam.position.clone().sub(this.pivot);
      const sph = new THREE.Spherical().setFromVector3(off);
      sph.theta -= dx * 0.006;
      sph.phi = THREE.MathUtils.clamp(sph.phi - dy * 0.006, 0.02, Math.PI - 0.02);
      cam.position.copy(this.pivot).add(new THREE.Vector3().setFromSpherical(sph));
      cam.up.set(0, 1, 0);
      cam.lookAt(this.pivot);
      cam.updateMatrixWorld();
      this.syncAngles();
    } else if (this.mode === 'dolly') {
      this.#dolly(Math.exp(dy * 0.01));
    } else if (this.mode === 'pan') {
      const d = cam.position.distanceTo(this.pivot);
      const k = (2 * d * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / Math.max(1, this.el.clientHeight);
      const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
      const v = right.multiplyScalar(-dx * k).add(up.multiplyScalar(dy * k));
      cam.position.add(v);
      this.pivot.add(v);
      cam.updateMatrixWorld();
    }
    this.onChange?.();
  }

  #dolly(factor: number) {
    const cam = this.camera;
    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    // точка позади камеры (после полёта) — переносим вперёд
    if (this.pivot.clone().sub(cam.position).dot(dir) <= 0.05) this.pivot.copy(cam.position).addScaledVector(dir, 4);
    const d = Math.max(0.05, cam.position.distanceTo(this.pivot) * factor);
    cam.position.copy(this.pivot).addScaledVector(dir, -d);
    cam.updateMatrixWorld();
  }

  #wheel = (e: WheelEvent) => {
    if (!this.enabled || e.ctrlKey) return;
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    if (this.mode === 'fly') { this.speed = THREE.MathUtils.clamp(this.speed * Math.exp(-dy * 0.002), 0.2, 200); return; }
    this.#anim = null;
    this.#dolly(Math.exp(dy * 0.0015));
    this.onChange?.();
  };

  #menu = (e: Event) => e.preventDefault();

  /** Пока летим, клавиши полёта не уходят в горячие клавиши приложения (W — гизмо, S — разрезать и т. п.). */
  #key = (e: KeyboardEvent) => {
    if (this.mode !== 'fly') return;
    this.#shift = e.shiftKey;
    if (FLY_KEYS[e.code]) { this.#keys.add(e.code); e.preventDefault(); e.stopPropagation(); }
  };
  #keyUp = (e: KeyboardEvent) => {
    this.#shift = e.shiftKey;
    if (this.#keys.delete(e.code) && this.mode === 'fly') { e.preventDefault(); e.stopPropagation(); }
  };
}

/** Ортографические виды: сдвиг правой или средней кнопкой, колесо — масштаб у курсора. */
export class OrthoNav {
  enabled = true;
  onChange: (() => void) | null = null;
  constructor(readonly camera: THREE.OrthographicCamera, readonly el: HTMLElement, readonly center: THREE.Vector3) {
    el.addEventListener('pointerdown', this.#down);
    el.addEventListener('wheel', this.#wheel, { passive: false });
    el.addEventListener('contextmenu', this.#menu);
  }
  dispose() {
    this.el.removeEventListener('pointerdown', this.#down);
    this.el.removeEventListener('wheel', this.#wheel);
    this.el.removeEventListener('contextmenu', this.#menu);
  }
  #menu = (e: Event) => e.preventDefault();
  #down = (e: PointerEvent) => {
    if (!this.enabled || (e.button !== 1 && e.button !== 2)) return;
    e.preventDefault();
    e.stopPropagation();
    this.el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const cam = this.camera, k = (cam.top - cam.bottom) / cam.zoom / Math.max(1, this.el.clientHeight);
      const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
      this.center.add(right.multiplyScalar(-ev.movementX * k)).add(up.multiplyScalar(ev.movementY * k));
      this.onChange?.();
    };
    const up = () => { this.el.removeEventListener('pointermove', move); this.el.removeEventListener('pointerup', up); };
    this.el.addEventListener('pointermove', move);
    this.el.addEventListener('pointerup', up);
  };
  #wheel = (e: WheelEvent) => {
    if (!this.enabled || e.ctrlKey) return;
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this.camera.zoom = THREE.MathUtils.clamp(this.camera.zoom * Math.exp(-dy * 0.0015), 0.02, 200);
    this.camera.updateProjectionMatrix();
    this.onChange?.();
  };
}
