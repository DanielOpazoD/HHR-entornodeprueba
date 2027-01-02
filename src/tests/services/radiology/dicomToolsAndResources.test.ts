import { describe, expect, it, vi } from 'vitest';
import type { RenderingEngine } from '@cornerstonejs/core';
import type { Types as ToolTypes } from '@cornerstonejs/tools';

const { getVolume, enabled, toolGroupState } = vi.hoisted(() => ({
  getVolume: vi.fn(),
  enabled: vi.fn(),
  toolGroupState: {
    getToolGroup: vi.fn(),
    destroyToolGroup: vi.fn(),
  },
}));

vi.mock('@cornerstonejs/core', () => ({
  cache: { getVolume },
  getShouldUseCPURendering: () => false,
  getEnabledElement: enabled,
}));

vi.mock('@cornerstonejs/tools', () => ({
  BaseTool: class {
    configuration: object;
    constructor(props: { configuration: object }) {
      this.configuration = props.configuration;
    }
  },
  ToolGroupManager: toolGroupState,
}));

import { resetDicomVolumeGraphics } from '@/features/radiology/services/dicomGraphicsResources';
import { DicomReferencePointTool } from '@/features/radiology/services/dicomReferencePointTool';
import { destroyDicomToolGroup } from '@/features/radiology/services/dicomToolLifecycle';

describe('dicomGraphicsResources', () => {
  it('releases the GPU texture with its owning window before invalidating cached slices', () => {
    const calls: string[] = [];
    const owner = {};
    const releaseGraphicsResources = vi.fn(window => {
      expect(window).toBe(owner);
      calls.push('release');
    });
    getVolume.mockReturnValue({
      vtkOpenGLTexture: { releaseGraphicsResources },
      invalidate: () => calls.push('upload cached slices'),
    });
    const engine = {
      getViewports: () => [{ id: 'synthetic-viewport' }],
      getOffscreenMultiRenderWindow: () => ({ getOpenGLRenderWindow: () => owner }),
    } as unknown as RenderingEngine;
    resetDicomVolumeGraphics(engine, 'synthetic-volume');
    expect(calls).toEqual(['release', 'upload cached slices']);
  });
});

describe('orthogonal reference interaction', () => {
  it('clamps clicks and drags in voxel coordinates before broadcasting a physical point', () => {
    const movePoint = vi.fn();
    const tool = new DicomReferencePointTool({ configuration: { movePoint } });
    enabled.mockReturnValue({
      viewport: {
        getImageData: () => ({
          dimensions: [5, 6, 7],
          imageData: {
            worldToIndex: (world: number[]) => world.map(value => value - 10),
            indexToWorld: (index: number[]) => index.map(value => value + 10),
          },
        }),
      },
    });
    const event = {
      detail: { element: {}, currentPoints: { world: [-100, 20, 100] } },
      preventDefault: vi.fn(),
    };
    tool.preMouseDownCallback(event as unknown as ToolTypes.EventTypes.MouseDownEventType);
    expect(movePoint).toHaveBeenLastCalledWith([10, 15, 16]);
    expect(event.preventDefault).toHaveBeenCalled();
    event.detail.currentPoints.world = [12, 13, 14];
    tool.mouseDragCallback(event as unknown as ToolTypes.EventTypes.MouseDragEventType);
    expect(movePoint).toHaveBeenLastCalledWith([12, 13, 14]);
    event.detail.currentPoints.world = [NaN, 0, 0];
    tool.mouseDragCallback(event as unknown as ToolTypes.EventTypes.MouseDragEventType);
    expect(movePoint).toHaveBeenCalledTimes(2);
  });
});

describe('dicomToolLifecycle', () => {
  it('disables tool observers before removing the group registry entry', () => {
    const calls: string[] = [];
    toolGroupState.getToolGroup.mockReturnValue({
      getToolInstances: () => ({ TrackballRotate: {}, Crosshairs: {} }),
      setToolDisabled: (name: string) => calls.push(name),
    });
    toolGroupState.destroyToolGroup.mockImplementation(() => calls.push('destroy'));
    destroyDicomToolGroup('synthetic-group');
    expect(calls).toEqual(['TrackballRotate', 'Crosshairs', 'destroy']);
  });

  it('allows repeated teardown after the group was removed', () => {
    toolGroupState.getToolGroup.mockReturnValue(undefined);
    toolGroupState.destroyToolGroup.mockClear();
    destroyDicomToolGroup('already-closed');
    expect(toolGroupState.destroyToolGroup).not.toHaveBeenCalled();
  });
});
