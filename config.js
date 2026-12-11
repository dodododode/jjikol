// ─────────────────────────────────────────────
// 여기만 고치면 됩니다.
// 1) name: 앱 이름 (나중에 바꿔도 이 한 줄만 고치면 전체에 반영)
// 2) firebase: Firebase 콘솔 > 프로젝트 설정 > 내 앱 에 나오는 값 그대로 붙여넣기
// ─────────────────────────────────────────────
window.APP = {
  name: "찍올",
  maxPhotos: 100,          // 한 번에 올릴 수 있는 최대 장수
  // 방문자 집계: Google 애널리틱스 측정 ID (G-로 시작). 비워 두면 집계하지 않습니다.
  gaId: "",
  firebase: {
    apiKey: "AIzaSyD6RYhfF9PAToTmoxkQLSxUAXeCQDTY6nA",
    authDomain: "upload-business-photo.firebaseapp.com",
    projectId: "upload-business-photo",
    storageBucket: "upload-business-photo.firebasestorage.app",
    messagingSenderId: "509973531120",
    appId: "1:509973531120:web:fe7f5481e2402a6abb7535"
  }
};
