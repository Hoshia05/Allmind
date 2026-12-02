// Unified overlay layer for the viewer-grown Christmas tree (420×600 design stage).
// Uses zero requestAnimationFrame/interval loops; all animations are CSS-driven on events.
import { createKit } from './layer-kit.js';
import { createTreeView, TREE_CSS } from './christmas-tree.view.js';

export function mount(root, api) {
  const kit = createKit(api);
  let style = null;
  let stage = null;
  let view = null;

  function ensureMounted() {
    if (view) return view;
    style = document.createElement('style');
    style.textContent = TREE_CSS;
    root.append(style);
    stage = kit.stage(root, 420, 600);
    view = createTreeView(stage.el, { timers: kit });
    return view;
  }

  function clear() {
    view?.destroy();
    stage?.el.remove();
    style?.remove();
    view = stage = style = null;
  }

  if (api.demo) {
    const v = ensureMounted();
    v.setState({
      visible: true,
      star: true,
      ornaments: [
        { id: 'demo-1', slot: 1, icon: '공' },
        { id: 'demo-2', slot: 5, icon: '종' },
        { id: 'demo-3', slot: 16, icon: '선물' },
        { id: 'demo-4', slot: 28, icon: '눈송이' },
        { id: 'demo-5', slot: 48, icon: '사탕' },
        { id: 'demo-6', slot: 72, icon: '리본' },
      ],
    });
  } else {
    api.on('state', (data) => {
      if (!data?.visible) {
        clear();
        return;
      }
      ensureMounted().setState(data);
    });
    api.on('arrival', (data) => {
      if (view) view.showArrival(data);
    });
    api.on('caption', (data) => {
      if (view) view.showCaption(data);
    });
    api.on('star', () => {
      if (view) view.triggerStar();
    });
    api.on('twinkle', () => {
      if (view) view.triggerTwinkle();
    });
  }

  return {
    resize() { stage?.resize(); },
    unmount() {
      clear();
      kit.unmount();
    },
  };
}
