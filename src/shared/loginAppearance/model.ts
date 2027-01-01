import type { LoginBackgroundMode } from '@/hooks/controllers/loginBackgroundModeController';

export const landscapes = [
  { id: 'day', name: 'Día', src: '/images/login/hhr-login-day.webp' },
  { id: 'night', name: 'Noche', src: '/images/login/hhr-login-night.webp' },
  { id: 'dawn', name: 'Amanecer', src: '/images/login/hhr-login-dawn.webp' },
  { id: 'sunset', name: 'Atardecer', src: '/images/login/hhr-login-sunset.webp' },
] as const;

export interface Scene {
  image: string;
  text: string;
  color: string;
  font: 'sans' | 'serif' | 'mono';
  style: 'normal' | 'bold' | 'italic' | 'panel';
  position: 'top' | 'center' | 'bottom';
  size: number;
  x: number;
  y: number;
  fireworks: boolean;
}

export type Scenes = Record<LoginBackgroundMode, Scene>;

export const defaultScene = (mode: LoginBackgroundMode): Scene => ({
  image: mode,
  text: '',
  color: '#ffffff',
  font: 'serif',
  style: 'normal',
  position: 'bottom',
  size: 44,
  x: 50,
  y: 50,
  fireworks: false,
});

export const builtInImage = (id: string) => landscapes.find(item => item.id === id)?.src;
export const isUploadedImage = (id: string) => /^[a-f0-9]{32}$/.test(id);
