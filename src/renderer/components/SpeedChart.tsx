import React from 'react';

export interface SpeedSample {
  up: number;
  down: number;
}

interface SpeedChartProps {
  samples: SpeedSample[];
}

export const SpeedChart: React.FC<SpeedChartProps> = ({ samples }) => {
  const width = 520;
  const height = 88;
  const padY = 8;
  const count = Math.max(samples.length, 2);

  const maxVal = Math.max(
    1024 * 16,
    ...samples.map((s) => Math.max(s.up, s.down))
  );

  const buildPath = (key: 'down' | 'up', closeArea: boolean) => {
    const pts = samples.map((s, idx) => {
      const x = (idx / (count - 1)) * width;
      const ratio = Math.min(1, s[key] / maxVal);
      const y = height - padY - ratio * (height - padY * 2);
      return [x, y] as const;
    });
    if (pts.length === 0) return '';
    const line = pts
      .map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`)
      .join(' ');
    if (!closeArea) return line;
    return `${line} L ${width} ${height} L 0 ${height} Z`;
  };

  return (
    <div className="relative h-24 w-full overflow-hidden rounded-xl border border-neutral-100 bg-neutral-50/70 dark:border-white/[0.05] dark:bg-[#131316]">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="h-full w-full"
      >
        <defs>
          <linearGradient id="codexDownGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#10a37f" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#10a37f" stopOpacity="0.0" />
          </linearGradient>
          <linearGradient id="codexUpGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#71717a" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#71717a" stopOpacity="0.0" />
          </linearGradient>
        </defs>

        <line
          x1="0"
          y1={height * 0.35}
          x2={width}
          y2={height * 0.35}
          stroke="currentColor"
          className="text-neutral-200/80 dark:text-white/[0.06]"
          strokeDasharray="2 4"
          strokeWidth="1"
        />
        <line
          x1="0"
          y1={height * 0.68}
          x2={width}
          y2={height * 0.68}
          stroke="currentColor"
          className="text-neutral-200/80 dark:text-white/[0.06]"
          strokeDasharray="2 4"
          strokeWidth="1"
        />

        <path d={buildPath('down', true)} fill="url(#codexDownGrad)" />
        <path
          d={buildPath('down', false)}
          fill="none"
          stroke="#10a37f"
          strokeWidth="1.75"
          strokeLinejoin="round"
        />

        <path d={buildPath('up', true)} fill="url(#codexUpGrad)" />
        <path
          d={buildPath('up', false)}
          fill="none"
          stroke="#71717a"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
};
