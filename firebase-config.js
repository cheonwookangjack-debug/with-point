/**
 * ============================================================
 *  위드 포인트 · Firebase Realtime Database 설정
 * ============================================================
 *
 *  여기에 Firebase 콘솔의 웹 앱 설정을 그대로 붙여넣으면
 *  앱이 자동으로 Firebase 실시간 동기화 모드로 전환됩니다.
 *  (태블릿에서 등록한 손님이 사장님 폰에 즉시 나타납니다.)
 *
 *  값이 비어 있으면 앱은 자동으로
 *  "데모 모드 (로컬 저장)"으로 동작합니다.
 *
 *  Firebase 콘솔 → 프로젝트 설정(⚙️) → 내 앱 → SDK 설정 및 구성
 *  → "구성"을 선택하면 아래와 같은 값이 나옵니다.
 */
export const firebaseConfig = {
  apiKey: "AIzaSyDf0umaZpN3iW-ZjMdBP5POq-PgInP3sB0",
  authDomain: "with-points.firebaseapp.com",
  databaseURL: "https://with-points-default-rtdb.firebaseio.com",
  projectId: "with-points",
  storageBucket: "with-points.firebasestorage.app",
  messagingSenderId: "384399501601",
  appId: "1:384399501601:web:b86816abbc3bbacdf67660"
};

/** 세 값이 모두 채워져 있으면 Firebase 모드로 동작합니다. */
export function isFirebaseConfigured(c = firebaseConfig) {
  return Boolean(c && c.apiKey && c.databaseURL && c.projectId);
}
