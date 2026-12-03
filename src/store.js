import { create } from 'zustand'

// 화면 상태(UI·조작). 서버 데이터는 TanStack Query(queries.js)가 맡는다.
export const useStore = create((set) => ({
  pilot: null, // 조종 대상: null(지도 보기) | 'drone' | 'avatar' | 'car'
  setPilot: (pilot) => set({ pilot, pick: null }),
  mode: 'real3d', // 건물 표시: 'real3d'(vworld 실사 3D) | 'model'(GIS 외곽 + 표제부 높이로 세운 모형)
  setMode: (mode) => set({ mode }),
  hud: { speed: 0, alt: 0, hits: 0, bump: false, boost: 1, boosting: false, drift: false },
  setHud: (hud) => set({ hud }),
  pick: null, // 클릭한 지점 [동 m, 북 m]
  setPick: (pick) => set({ pick }),
  steerSens: 1, // 자동차 회전 감도(배율)
  setSteerSens: (steerSens) => set({ steerSens }),
  panelOpen: true, // 좌측 상단 정보창 펼침/최소화
  togglePanel: () => set((s) => ({ panelOpen: !s.panelOpen })),
  tiles: { loaded: 0, error: null },
  setTiles: (t) => set((s) => ({ tiles: { ...s.tiles, ...t } })),
}))
