import { Crop, MessageSquare, MoveHorizontal, MoveVertical, Sparkles } from 'lucide-react';
import type { Scene } from '@/shared/loginAppearance/model';

interface Props {
  scene: Scene;
  onChange: (patch: Partial<Scene>) => void;
}

export function SceneEditor({ scene, onChange }: Props) {
  return (
    <div className="space-y-3">
      <section className="inspector">
        <h2>
          <MessageSquare size={19} /> Mensaje
        </h2>
        <label>
          Texto del mensaje
          <textarea
            maxLength={120}
            rows={2}
            placeholder="¡Feliz Navidad!"
            value={scene.text}
            onChange={event => onChange({ text: event.target.value })}
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label>
            Tipografía
            <select
              value={scene.font}
              onChange={event => onChange({ font: event.target.value as Scene['font'] })}
            >
              <option value="serif">Clásica</option>
              <option value="sans">Moderna</option>
              <option value="mono">Monoespaciada</option>
            </select>
          </label>
          <label>
            Color
            <span className="flex items-center gap-2 rounded-lg border border-slate-300 px-2">
              <input
                type="color"
                value={scene.color}
                onChange={event => onChange({ color: event.target.value })}
              />
              <span className="font-mono text-xs uppercase">{scene.color}</span>
            </span>
          </label>
          <label>
            Tamaño
            <select
              value={scene.size}
              onChange={event => onChange({ size: Number(event.target.value) })}
            >
              {[20, 28, 36, 44, 56, 68, 80].map(size => (
                <option key={size} value={size}>
                  {size} px
                </option>
              ))}
            </select>
          </label>
          <label>
            Posición
            <select
              value={scene.position}
              onChange={event => onChange({ position: event.target.value as Scene['position'] })}
            >
              <option value="top">Superior</option>
              <option value="center">Centro</option>
              <option value="bottom">Inferior</option>
            </select>
          </label>
        </div>
        <label>
          Estilo
          <select
            value={scene.style}
            onChange={event => onChange({ style: event.target.value as Scene['style'] })}
          >
            <option value="normal">Normal</option>
            <option value="bold">Negrita</option>
            <option value="italic">Cursiva</option>
            <option value="panel">Fondo oscuro</option>
          </select>
        </label>
        <label className="flex cursor-pointer items-center gap-2 border-t border-slate-200 pt-3">
          <Sparkles size={18} /> Fuegos artificiales
          <input
            type="checkbox"
            role="switch"
            checked={scene.fireworks}
            onChange={event => onChange({ fireworks: event.target.checked })}
          />
        </label>
      </section>
      <section className="inspector">
        <h2>
          <Crop size={19} /> Encuadre
        </h2>
        {(['x', 'y'] as const).map(axis => (
          <label key={axis} className="flex items-center gap-2">
            {axis === 'x' ? <MoveHorizontal size={17} /> : <MoveVertical size={17} />}
            <span className="w-16">{axis === 'x' ? 'Horizontal' : 'Vertical'}</span>
            <input
              type="range"
              min="0"
              max="100"
              value={scene[axis]}
              onChange={event => onChange({ [axis]: Number(event.target.value) })}
            />
            <span className="w-10 text-right tabular-nums">{scene[axis]}%</span>
          </label>
        ))}
      </section>
    </div>
  );
}
