import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play, Volume2 } from 'lucide-react';

interface AudioNotePlayerProps {
  src?: string;
  fileName?: string;
  durationSec?: number;
  messageId: string;
}

const WAVEFORM_BARS = [35, 65, 48, 88, 72, 40, 92, 60, 44, 78, 85, 52, 68, 95, 42, 64, 74, 38, 56, 46];

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const AudioNotePlayer: React.FC<AudioNotePlayerProps> = ({
  src,
  fileName,
  durationSec = 4,
  messageId,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [totalDuration, setTotalDuration] = useState(durationSec);
  const [currentTime, setCurrentTime] = useState(0);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const handleLoaded = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setTotalDuration(audio.duration);
      }
    };
    const handleTimeUpdate = () => {
      if (audio.duration > 0) {
        setCurrentTime(audio.currentTime);
        setProgress((audio.currentTime / audio.duration) * 100);
      }
    };
    const handleEnded = () => {
      setIsPlaying(false);
      setProgress(0);
      setCurrentTime(0);
    };

    audio.addEventListener('loadedmetadata', handleLoaded);
    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('ended', handleEnded);

    return () => {
      audio.removeEventListener('loadedmetadata', handleLoaded);
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('ended', handleEnded);
    };
  }, [src]);

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio || !src) return;

    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      try {
        await audio.play();
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
      }
    }
  };

  return (
    <div className="mt-2.5 flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-2.5">
      {src && <audio ref={audioRef} src={src} preload="metadata" />}

      <button
        type="button"
        onClick={togglePlay}
        disabled={!src}
        aria-label={isPlaying ? `إيقاف الرسالة الصوتية ${fileName || messageId}` : `تشغيل الرسالة الصوتية ${fileName || messageId}`}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#0D7A5F] text-white transition-colors hover:bg-[#0A624C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D7A5F] disabled:cursor-not-allowed disabled:bg-slate-300"
      >
        {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-[-1px]" />}
      </button>

      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2 text-xs text-slate-600">
          <span className="flex items-center gap-1.5 truncate font-medium text-slate-800">
            <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#0D7A5F]" />
            <span className="truncate font-mono-num" dir="ltr">
              {fileName || 'voice-note.opus'}
            </span>
          </span>
          <span className="font-mono-num shrink-0 text-slate-500">
            {isPlaying ? formatDuration(currentTime) : formatDuration(totalDuration)}
          </span>
        </div>

        <div className="mt-2 flex h-6 items-center gap-1" aria-hidden="true">
          {WAVEFORM_BARS.map((heightPct, idx) => {
            const barPct = ((idx + 1) / WAVEFORM_BARS.length) * 100;
            const active = barPct <= progress;
            return (
              <span key={idx} className="flex h-full flex-1 items-center justify-center">
                <span
                  style={{ height: `${heightPct}%` }}
                  className={`w-[3px] rounded-full transition-colors ${
                    active ? 'bg-[#0D7A5F]' : 'bg-slate-300'
                  }`}
                />
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
};
