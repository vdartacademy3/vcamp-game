import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { animationController } from '../services/animationController';

interface StudioLightingProps {
  /** Intensity multiplier for procedural RoomEnvironment IBL (default 0.46). */
  environmentIntensity?: number;
  /** Whether a light studio background fill is active (true for white/light corporate surfaces). */
  lightTheme?: boolean;
}

/**
 * Lightweight, offline studio lighting and PMREM environment rig tuned for realistic human skin,
 * hair, eyes, and woven fabrics on integrated laptops (zero external HDR downloads).
 */
export const StudioLighting: React.FC<StudioLightingProps> = ({
  environmentIntensity = 0.46,
  lightTheme = true,
}) => {
  const { gl, scene } = useThree();

  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    pmrem.compileEquirectangularShader();
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);

    const prevEnv = scene.environment;
    const prevIntensity = (scene as THREE.Scene & { environmentIntensity?: number }).environmentIntensity;

    scene.environment = envTarget.texture;
    (scene as THREE.Scene & { environmentIntensity?: number }).environmentIntensity = environmentIntensity;

    roomEnv.dispose();
    pmrem.dispose();

    return () => {
      scene.environment = prevEnv;
      if (typeof prevIntensity === 'number') {
        (scene as THREE.Scene & { environmentIntensity?: number }).environmentIntensity = prevIntensity;
      }
      envTarget.dispose();
    };
  }, [gl, scene, environmentIntensity]);

  return (
    <>
      <hemisphereLight
        args={[
          lightTheme ? '#f8fafc' : '#e2e8f0',
          lightTheme ? '#cbd5e1' : '#334155',
          0.62,
        ]}
      />
      {/* Warm daylight key light angled for facial dimensionality without harsh blown highlights */}
      <directionalLight
        position={[2.2, 3.6, 3.1]}
        intensity={1.38}
        color="#fff8f0"
        castShadow
        shadow-mapSize={[512, 512]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.025}
        shadow-camera-near={0.5}
        shadow-camera-far={12}
        shadow-camera-left={-1.6}
        shadow-camera-right={1.6}
        shadow-camera-top={2.2}
        shadow-camera-bottom={-1.6}
      />
      {/* Cool subtle sky fill light matching VCamp light-blue surfaces */}
      <directionalLight position={[-2.6, 1.9, 2.2]} intensity={0.58} color="#eaf3ff" />
      {/* Crisp back/rim separation light to lift dark hair and suit shoulders off white backgrounds */}
      <directionalLight position={[-1.0, 2.8, -2.8]} intensity={0.68} color="#ffffff" />
    </>
  );
};

function createSoftShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(
      size / 2,
      size / 2,
      size * 0.08,
      size / 2,
      size / 2,
      size * 0.5
    );
    grad.addColorStop(0, 'rgba(23, 43, 77, 0.34)');
    grad.addColorStop(0.55, 'rgba(23, 43, 77, 0.14)');
    grad.addColorStop(1, 'rgba(23, 43, 77, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface GroundedContactShadowProps {
  y?: number;
  radius?: number;
  enableMotionScroll?: boolean;
}

/**
 * Combines a real ShadowMaterial receiver with a subtle radial contact shadow beneath the feet,
 * reacting smoothly to jumps/knockdowns and optionally showing subtle floor grid speed when walking/running.
 */
export const GroundedContactShadow: React.FC<GroundedContactShadowProps> = ({
  y = -1.1,
  radius = 0.72,
  enableMotionScroll = false,
}) => {
  const contactDiscRef = useRef<THREE.Mesh>(null);
  const gridOffsetRef = useRef(0);
  const movingGridRef = useRef<THREE.GridHelper>(null);

  const shadowTex = useMemo(() => createSoftShadowTexture(), []);

  useEffect(() => {
    return () => {
      shadowTex.dispose();
    };
  }, [shadowTex]);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    const animState = animationController.getState();

    if (contactDiscRef.current) {
      const isJump = animState.activeState === 'JUMP';
      const isKnockdown = animState.activeState === 'KNOCKDOWN';
      const targetScale = isKnockdown ? 1.38 : isJump ? 0.76 : 1.0;
      const targetOpacity = isJump ? 0.52 : 0.9;
      contactDiscRef.current.scale.x = THREE.MathUtils.lerp(
        contactDiscRef.current.scale.x,
        targetScale,
        0.14
      );
      contactDiscRef.current.scale.y = contactDiscRef.current.scale.x;
      const mat = contactDiscRef.current.material as THREE.MeshBasicMaterial;
      mat.opacity = THREE.MathUtils.lerp(mat.opacity, targetOpacity, 0.14);
    }

    if (enableMotionScroll && movingGridRef.current) {
      const speed =
        animState.activeState === 'RUN'
          ? 2.4 * animState.playbackSpeed
          : animState.activeState === 'WALK'
          ? 1.15 * animState.playbackSpeed
          : 0;
      if (speed > 0) {
        gridOffsetRef.current = (gridOffsetRef.current - speed * dt) % 0.5;
        movingGridRef.current.position.z = gridOffsetRef.current;
      } else {
        movingGridRef.current.position.z = THREE.MathUtils.lerp(
          movingGridRef.current.position.z,
          0,
          0.18
        );
      }
    }
  });

  return (
    <group>
      {/* Real directional cast shadow receiver */}
      <mesh position={[0, y - 0.002, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[6, 6]} />
        <shadowMaterial transparent opacity={0.18} color="#0f172a" />
      </mesh>

      {/* Soft ambient occlusion contact disc directly under shoes */}
      <mesh ref={contactDiscRef} position={[0, y + 0.001, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[radius * 2, radius * 2]} />
        <meshBasicMaterial map={shadowTex} transparent opacity={0.9} depthWrite={false} />
      </mesh>

      {enableMotionScroll && (
        <gridHelper
          ref={movingGridRef}
          args={[7, 14, '#cbd5e1', '#e2e8f0']}
          position={[0, y - 0.003, 0]}
        />
      )}
    </group>
  );
};
