// Shared contract fixtures for Xylem per-scene overlay layouts (v2).
// Consumed by both Core Builder and Editor Builder in parallel before core runtime integration.

export const FIXTURE_IDS = Object.freeze({
  DEFAULT_PROFILE: 'default',
  PROGRAM_SCENE: '채팅화면',
  PROGRAM_PROFILE: 'scene-chat',
  INACTIVE_SCENE: '게임화면',
  INACTIVE_PROFILE: 'scene-game',
  UNMAPPED_SCENE: '대기화면',
  ORPHANED_SCENE: '이전장면',
  TEXT_LAYER_1: 'text:box-1',
  TEXT_LAYER_2: 'text:box-2',
  TREE_LAYER: 'christmas-tree',
  DECOR_LAYER: 'decor',
  ROULETTE_LAYER: 'roulette',
  ROULETTE_BOARD_LAYER: 'roulette-board',
  DOGFIGHT_LAYER: 'dogfight',
  DRAW_LAYER: 'draw',
  PETS_LAYER: 'pets',
});

export const FIXTURE_REVISIONS = Object.freeze({
  INITIAL: 'rev-1',
  AFTER_PATCH: 'rev-2',
  AFTER_BULK: 'rev-3',
  AFTER_COPY: 'rev-4',
  AFTER_CLEAR: 'rev-5',
  AFTER_GLOBAL: 'rev-6',
  AFTER_RESET: 'rev-7',
  STALE: 'rev-0',
});

export function previewIframeUrl(profileId, base = '') {
  return `${base}/xylem/overlay.html?preview=1&profile=${encodeURIComponent(profileId)}`;
}

export function previewSseUrl(profileId, base = '') {
  return `${base}/api/xylem/overlay/preview-events?profile=${encodeURIComponent(profileId)}`;
}

export const KOREAN_ERRORS = Object.freeze({
  STALE_REVISION: '다른 곳에서 배치가 바뀌었어요. 새로 고친 뒤 다시 시도해 주세요',
  PROFILE_NOT_FOUND: '그 배치가 없어요',
  LAYER_NOT_FOUND: '그 레이어가 없어요',
  INVALID_NUMBER: (label = '값') => `${label}은(는) 숫자여야 해요`,
  INVALID_ROTATION: '회전 각도는 -180에서 180 사이의 정수여야 해요',
  INVALID_TEXT_PLACEMENT: '텍스트 위치 설정이 올바르지 않아요',
  SCENE_NOT_FOUND: '현재 OBS에 없는 장면이에요',
  SCENE_MAP_CAPACITY: '장면 배치는 최대 100개까지 만들 수 있어요',
  PROFILE_CAPACITY: '배치는 최대 128개까지 만들 수 있어요',
  GLOBAL_USE_FEATURE_SWITCH: '텍스트와 시즌 장식은 각 기능의 전체 켜기/끄기를 사용해 주세요',
  LEGACY_PACK_WRITE: '예전 오버레이 팩에서는 배치를 바꿀 수 없어요. 기본 팩으로 전환해 주세요',
  LEGACY_TREE_SCENES: '장면별 트리 표시는 오버레이 배치에서 설정해 주세요',
});

export function makeDefaultLayers() {
  return [
    {
      id: FIXTURE_IDS.ROULETTE_LAYER,
      type: 'roulette',
      label: '치즈 룰렛',
      x: 560,
      y: 90,
      w: 800,
      h: 900,
      z: 50,
      rotation: 0,
      visible: true,
      opacity: 1,
      locked: false,
      fit: 'native',
      opts: {},
    },
    {
      id: FIXTURE_IDS.ROULETTE_BOARD_LAYER,
      type: 'roulette-board',
      label: '룰렛 안내판',
      x: 1360,
      y: 40,
      w: 520,
      h: 760,
      z: 40,
      rotation: 0,
      visible: true,
      opacity: 1,
      locked: false,
      fit: 'contain',
      opts: {},
    },
    {
      id: FIXTURE_IDS.DOGFIGHT_LAYER,
      type: 'dogfight',
      label: '공중전',
      x: 0,
      y: 0,
      w: 1920,
      h: 1080,
      z: 20,
      rotation: 0,
      visible: false,
      opacity: 1,
      locked: false,
      fit: 'contain',
      opts: {},
    },
    {
      id: FIXTURE_IDS.DRAW_LAYER,
      type: 'draw',
      label: '시청자 추첨',
      x: 0,
      y: 0,
      w: 1920,
      h: 1080,
      z: 60,
      rotation: 0,
      visible: true,
      opacity: 1,
      locked: false,
      fit: 'contain',
      opts: {},
    },
    {
      id: FIXTURE_IDS.TEXT_LAYER_1,
      type: 'text-box',
      label: '텍스트 1',
      x: 120,
      y: 60,
      w: 1680,
      h: 220,
      z: 30,
      rotation: 0,
      visible: true,
      opacity: 1,
      locked: false,
      fit: 'native',
      binding: { boxId: '1' },
      textPlacement: null,
      opts: {},
    },
    {
      id: FIXTURE_IDS.TEXT_LAYER_2,
      type: 'text-box',
      label: '텍스트 2',
      x: 120,
      y: 800,
      w: 1680,
      h: 220,
      z: 31,
      rotation: -5,
      visible: true,
      opacity: 0.9,
      locked: false,
      fit: 'native',
      binding: { boxId: '2' },
      textPlacement: { anchor: 'bc', offsetX: 0, offsetY: 40 },
      opts: {},
    },
    {
      id: FIXTURE_IDS.PETS_LAYER,
      type: 'pets',
      label: '화면 펫',
      x: 0,
      y: 0,
      w: 1920,
      h: 1080,
      z: 10,
      rotation: 0,
      visible: false,
      opacity: 1,
      locked: false,
      fit: 'contain',
      opts: {},
    },
    {
      id: FIXTURE_IDS.TREE_LAYER,
      type: 'christmas-tree',
      label: '크리스마스 트리',
      x: 64,
      y: 435,
      w: 420,
      h: 600,
      z: 8,
      rotation: 0,
      visible: false,
      opacity: 1,
      locked: false,
      fit: 'contain',
      opts: {},
    },
    {
      id: FIXTURE_IDS.DECOR_LAYER,
      type: 'decor',
      label: '시즌 장식',
      x: 0,
      y: 0,
      w: 1920,
      h: 1080,
      z: 5,
      rotation: 0,
      visible: true,
      opacity: 1,
      locked: false,
      fit: 'stretch',
      opts: {},
    },
  ];
}

export function makeContractLayoutDoc() {
  const defaultLayers = makeDefaultLayers();
  const chatLayers = makeDefaultLayers().map((l) => {
    if (l.id === FIXTURE_IDS.TEXT_LAYER_1) return { ...l, x: 80, y: 40, rotation: 0 };
    if (l.id === FIXTURE_IDS.TREE_LAYER) return { ...l, visible: true };
    return l;
  });
  const gameLayers = makeDefaultLayers().map((l) => {
    if (l.id === FIXTURE_IDS.TEXT_LAYER_1) return { ...l, x: 80, y: 820, rotation: 12 };
    if (l.id === FIXTURE_IDS.ROULETTE_LAYER) return { ...l, x: 40, y: 80, w: 600, h: 675, visible: false };
    return l;
  });

  return {
    schemaVersion: 2,
    canvas: { w: 1920, h: 1080 },
    mode: 'per-scene',
    activeProfile: FIXTURE_IDS.PROGRAM_PROFILE,
    sceneMap: {
      [FIXTURE_IDS.PROGRAM_SCENE]: FIXTURE_IDS.PROGRAM_PROFILE,
      [FIXTURE_IDS.INACTIVE_SCENE]: FIXTURE_IDS.INACTIVE_PROFILE,
    },
    hiddenLayers: [],
    profiles: {
      [FIXTURE_IDS.DEFAULT_PROFILE]: { name: '기본 배치', layers: defaultLayers },
      [FIXTURE_IDS.PROGRAM_PROFILE]: { name: FIXTURE_IDS.PROGRAM_SCENE, layers: chatLayers },
      [FIXTURE_IDS.INACTIVE_PROFILE]: { name: FIXTURE_IDS.INACTIVE_SCENE, layers: gameLayers },
    },
  };
}

export function makeGetLayoutResponse(overrides = {}) {
  const layout = makeContractLayoutDoc();
  return {
    ok: true,
    layout,
    defaults: makeDefaultLayers(),
    activeTopics: ['christmas-tree', 'decor', 'draw', 'roulette', 'roulette-board', 'text'],
    connections: { unified: 1, preview: 0, legacy: 0 },
    obs: {
      connected: true,
      programScene: FIXTURE_IDS.PROGRAM_SCENE,
      scenes: [
        FIXTURE_IDS.PROGRAM_SCENE,
        FIXTURE_IDS.INACTIVE_SCENE,
        FIXTURE_IDS.UNMAPPED_SCENE,
      ],
    },
    revision: FIXTURE_REVISIONS.INITIAL,
    ...overrides,
  };
}

export function makeMutationResponses() {
  const baseLayers = makeContractLayoutDoc().profiles[FIXTURE_IDS.INACTIVE_PROFILE].layers;
  const patchedLayer = { ...baseLayers[0], x: 100, y: 120, rotation: 15 };
  return {
    patchLayer: {
      ok: true,
      layer: patchedLayer,
      revision: FIXTURE_REVISIONS.AFTER_PATCH,
    },
    setLayout: {
      ok: true,
      layers: baseLayers,
      revision: FIXTURE_REVISIONS.AFTER_BULK,
    },
    reset: {
      ok: true,
      layers: makeDefaultLayers(),
      revision: FIXTURE_REVISIONS.AFTER_RESET,
    },
    copySceneLayout: {
      ok: true,
      profile: {
        id: 'scene-wait',
        name: FIXTURE_IDS.UNMAPPED_SCENE,
        layers: makeDefaultLayers(),
      },
      revision: FIXTURE_REVISIONS.AFTER_COPY,
    },
    clearSceneLayout: {
      ok: true,
      profile: {
        id: FIXTURE_IDS.DEFAULT_PROFILE,
        name: '기본 배치',
        layers: makeDefaultLayers(),
      },
      revision: FIXTURE_REVISIONS.AFTER_CLEAR,
    },
    layerGlobal: {
      ok: true,
      hiddenLayers: [FIXTURE_IDS.TREE_LAYER],
      revision: FIXTURE_REVISIONS.AFTER_GLOBAL,
    },
    staleError: {
      status: 400,
      body: { ok: false, error: KOREAN_ERRORS.STALE_REVISION },
    },
    missingProfileError: {
      status: 400,
      body: { ok: false, error: KOREAN_ERRORS.PROFILE_NOT_FOUND },
    },
  };
}

export function makeSseSequence() {
  const doc = makeContractLayoutDoc();
  const programLayers = doc.profiles[FIXTURE_IDS.PROGRAM_PROFILE].layers;
  const boxes = [
    { id: '1', name: '텍스트 1', text: '첫 번째 텍스트', visible: true, style: { anchor: 'bc', offsetX: 0, offsetY: 80 }, anim: { in: 'fade', loop: 'none', change: 'fade', speed: 1 }, rev: 1 },
    { id: '2', name: '텍스트 2', text: '두 번째 텍스트', visible: true, style: { anchor: 'bc', offsetX: 0, offsetY: 80 }, anim: { in: 'fade', loop: 'none', change: 'fade', speed: 1 }, rev: 1 },
  ];
  return [
    {
      event: 'hello',
      data: { pack: '1.10.0', schemaVersion: 2, canvas: { w: 1920, h: 1080 } },
    },
    {
      event: 'layout',
      data: { profile: FIXTURE_IDS.PROGRAM_PROFILE, layers: programLayers },
    },
    {
      event: 'topic',
      data: {
        topic: 'text',
        event: 'boxes',
        layerId: FIXTURE_IDS.TEXT_LAYER_1,
        data: boxes,
      },
    },
    {
      event: 'topic',
      data: {
        topic: 'text',
        event: 'boxes',
        layerId: FIXTURE_IDS.TEXT_LAYER_2,
        data: boxes,
      },
    },
  ];
}
