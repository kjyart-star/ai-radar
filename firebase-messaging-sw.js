/* AI 레이더 — 웹 푸시 서비스 워커 (Firebase Cloud Messaging)
   보내는 쪽(scripts/send-push.mjs)이 data 전용 메시지를 보내므로 여기서 직접 알림을 띄운다.
   data: { title, body, url, tag }. url 은 같은 출처 주소만 연다. */
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyCj1T3puOwcRismiRMcx3Yoip0IwYiEcDM",
  authDomain: "ai-radar-74be8.firebaseapp.com",
  projectId: "ai-radar-74be8",
  messagingSenderId: "612416004286",
  appId: "1:612416004286:web:d4863eac918aecd5ea3eef"
});

var messaging = firebase.messaging();

function safeUrl(u) {
  try {
    var x = new URL(u || "/", self.location.origin);
    return x.origin === self.location.origin ? x.href : self.location.origin + "/";
  } catch (e) {
    return self.location.origin + "/";
  }
}

messaging.onBackgroundMessage(function (payload) {
  var d = (payload && payload.data) || {};
  return self.registration.showNotification(d.title || "AI 레이더", {
    body: d.body || "",
    icon: "/assets/icons/icon-192.png",
    badge: "/assets/icons/icon-192.png",
    tag: d.tag || undefined,
    data: { url: safeUrl(d.url) }
  });
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var url = safeUrl(event.notification.data && event.notification.data.url);
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        var c = list[i];
        if (c.url.split("#")[0] === url.split("#")[0] && "focus" in c) {
          if ("navigate" in c) return c.navigate(url).then(function (w) { return w && w.focus(); });
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
