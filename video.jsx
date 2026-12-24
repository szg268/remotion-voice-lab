import React from 'react';
import {
  AbsoluteFill,
  Audio,
  Composition,
  Img,
  Sequence,
  interpolate,
  random,
  registerRoot,
  staticFile,
  useCurrentFrame,
} from 'remotion';

const FPS = 30;
const FONT = '"Noto Serif CJK SC", "Source Han Serif SC", "Microsoft YaHei", "PingFang SC", serif';
const SANS = '"Noto Sans CJK SC", "Microsoft YaHei", "PingFang SC", sans-serif';

const STARS = Array.from({length: 160}, (_, i) => ({
  x: random(`x${i}`) * 100,
  y: random(`y${i}`) * 100,
  r: 1 + random(`r${i}`) * 2.4,
  phase: random(`p${i}`) * Math.PI * 2,
  speed: 0.03 + random(`s${i}`) * 0.08,
}));

const Sky = () => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill
      style={{background: 'radial-gradient(ellipse at 50% 20%, #1b2f6b 0%, #0a1233 55%, #03061a 100%)'}}
    >
      {STARS.map((s, i) => (
        <div
          key={i}
          style={{
            position: 'absolute',
            left: `${s.x}%`,
            top: `${s.y}%`,
            width: s.r * 2,
            height: s.r * 2,
            borderRadius: '50%',
            background: '#fff6d6',
            boxShadow: '0 0 8px #ffe9a8',
            opacity: 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(frame * s.speed + s.phase)),
          }}
        />
      ))}
    </AbsoluteFill>
  );
};

const Scene = ({seg, index, total, burnSubtitles = false}) => {
  const frame = useCurrentFrame();
  const fadeIn = interpolate(frame, [0, 12], [0, 1], {extrapolateRight: 'clamp'});
  const rise = interpolate(frame, [0, 20], [30, 0], {extrapolateRight: 'clamp'});
  const zoom = interpolate(frame, [0, seg.durationInFrames], [1, 1.06]);
  return (
    <AbsoluteFill style={{opacity: fadeIn}}>
      <div
        style={{
          position: 'absolute',
          top: 60,
          width: '100%',
          textAlign: 'center',
          transform: `translateY(${rise}px)`,
          fontFamily: FONT,
          fontWeight: 800,
          fontSize: 104,
          letterSpacing: 6,
          background: 'linear-gradient(180deg, #fff3b0 0%, #f2c14e 50%, #b8860b 100%)',
          WebkitBackgroundClip: 'text',
          backgroundClip: 'text',
          color: 'transparent',
          filter: 'drop-shadow(0 4px 14px rgba(242,193,78,0.45))',
        }}
      >
        {seg.title}
      </div>
      {seg.image ? (
        <div
          style={{
            position: 'absolute',
            top: 230,
            left: 360,
            width: 1200,
            height: 600,
            borderRadius: 24,
            overflow: 'hidden',
            border: '3px solid rgba(242,193,78,0.7)',
            boxShadow: '0 0 40px rgba(242,193,78,0.25)',
          }}
        >
          <Img
            src={staticFile(seg.image)}
            style={{width: '100%', height: '100%', objectFit: 'contain', transform: `scale(${zoom})`}}
          />
        </div>
      ) : null}
      {burnSubtitles ? (
        <div
          style={{
            position: 'absolute',
            bottom: 70,
            left: 160,
            right: 160,
            textAlign: 'center',
            fontFamily: SANS,
            fontSize: 56,
            lineHeight: 1.4,
            color: '#fffaf0',
            textShadow: '0 2px 10px #000, 0 0 4px #000',
            background: 'rgba(3,6,26,0.55)',
            padding: '16px 32px',
            borderRadius: 16,
          }}
        >
          {seg.voice}
        </div>
      ) : null}
      <div
        style={{
          position: 'absolute',
          top: 40,
          right: 60,
          fontFamily: SANS,
          fontSize: 28,
          color: 'rgba(255,243,176,0.6)',
        }}
      >
        {index + 1} / {total}
      </div>
    </AbsoluteFill>
  );
};

const Main = ({segments, burnSubtitles = false}) => (
  <AbsoluteFill>
    <Sky />
    {segments.map((seg, i) => (
      <Sequence key={i} from={seg.from} durationInFrames={seg.durationInFrames}>
        <Scene seg={seg} index={i} total={segments.length} burnSubtitles={burnSubtitles} />
        <Audio src={staticFile(seg.audio)} />
      </Sequence>
    ))}
  </AbsoluteFill>
);

const Root = () => (
  <Composition
    id="Main"
    component={Main}
    width={1920}
    height={1080}
    fps={FPS}
    durationInFrames={FPS}
    defaultProps={{segments: [], burnSubtitles: false}}
    calculateMetadata={({props}) => {
      const total = props.segments.reduce((n, s) => n + s.durationInFrames, 0);
      return {durationInFrames: Math.max(1, total)};
    }}
  />
);

registerRoot(Root);
