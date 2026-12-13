const appState = {
  currentUser: null,
  lostItems: [],
  foundItems: [],
  myLostItems: [],
  myFoundItems: [],
  matches: [],
  notifications: [],
  contacts: [],
  conversations: {},
  selectedChatUserId: null,
  admin: null,
  notifCount: 0,
  socket: null
};

const catEmoji = {
  Electronics: "💻",
  Bags: "🎒",
  "ID Cards": "🪪",
  Books: "📚",
  Stationery: "✏️",
  Keys: "🔑",
  Clothing: "🧥",
  Other: "📦"
};

let currentDetailId = null;

async function api(path, options = {}) {
  const isFormData = options.body instanceof FormData;
  const response = await fetch(path, {
    headers: {
      ...(isFormData ? {} : { "Content-Type": "application/json" }),
      ...(options.headers || {})
    },
    ...options
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message || "Request failed.");
  }
  return data;
}

function goTo(screenId) {
  document.querySelectorAll(".screen").forEach((screen) => screen.classList.remove("active"));
  document.getElementById(screenId)?.classList.add("active");
}

async function navTo(page) {
  document.querySelectorAll(".page").forEach((pageEl) => pageEl.classList.remove("active"));
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.remove("active"));
  document.getElementById(`page-${page}`)?.classList.add("active");
  document.getElementById(`nav-${page}`)?.classList.add("active");
  if (appState.currentUser) {
    await loadAppData();
    if (page === "messages") {
      await ensureChatReady();
    }
  }
}

function switchTab(button, targetId) {
  const parent = button.closest(".tabs") || button.parentNode;
  parent.querySelectorAll(".tab").forEach((tab) => tab.classList.remove("active"));
  button.classList.add("active");
  const siblingIds = Array.from(parent.querySelectorAll(".tab"))
    .map((tab) => tab.getAttribute("onclick")?.match(/'([^']+)'/)?.[1])
    .filter(Boolean);
  siblingIds.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = "none";
  });
  const target = document.getElementById(targetId);
  if (target) target.style.display = "block";
}

async function doLogin() {
  const alertEl = document.getElementById("login-alert");
  try {
    const payload = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        email: document.getElementById("login-email").value.trim(),
        password: document.getElementById("login-pass").value.trim()
      })
    });
    alertEl.classList.remove("show");
    applyBootstrap(payload);
    initApp();
  } catch (error) {
    showAlert(alertEl, error.message);
  }
}

async function doRegister() {
  const errEl = document.getElementById("reg-alert");
  const successEl = document.getElementById("reg-success");
  try {
    const result = await api("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        name: document.getElementById("r-name").value.trim(),
        roll: document.getElementById("r-roll").value.trim(),
        email: document.getElementById("r-email").value.trim(),
        phone: document.getElementById("r-phone").value.trim(),
        dept: document.getElementById("r-dept").value,
        role: document.getElementById("r-role").value,
        password: document.getElementById("r-pass").value.trim()
      })
    });
    errEl.classList.remove("show");
    successEl.textContent = result.message;
    successEl.classList.add("show");
    setTimeout(() => {
      successEl.classList.remove("show");
      goTo("login-screen");
    }, 1800);
  } catch (error) {
    showAlert(errEl, error.message);
  }
}

async function doLogout() {
  try {
    await api("/api/auth/logout", { method: "POST", body: JSON.stringify({}) });
  } catch (_) {
    // noop
  }
  if (appState.socket) {
    appState.socket.close();
    appState.socket = null;
  }
  Object.assign(appState, {
    currentUser: null,
    lostItems: [],
    foundItems: [],
    myLostItems: [],
    myFoundItems: [],
    matches: [],
    notifications: [],
    contacts: [],
    conversations: {},
    selectedChatUserId: null,
    admin: null,
    notifCount: 0
  });
  document.getElementById("login-email").value = "";
  document.getElementById("login-pass").value = "";
  goTo("login-screen");
  showToast("Signed out successfully.", "info");
}

function applyBootstrap(payload) {
  appState.currentUser = payload.user;
  appState.lostItems = payload.items.lost;
  appState.foundItems = payload.items.found;
  appState.myLostItems = payload.items.mine.lost;
  appState.myFoundItems = payload.items.mine.found;
  appState.matches = payload.matches || [];
  appState.notifications = payload.notifications || [];
  appState.contacts = payload.chat?.contacts || [];
  appState.admin = payload.admin || null;
  appState.notifCount = payload.notificationCount || 0;

  document.getElementById("stat-lost").textContent = payload.dashboard.myLostCount;
  document.getElementById("stat-found").textContent = payload.dashboard.myFoundCount;
  document.getElementById("stat-claims").textContent = payload.dashboard.pendingClaims;
  document.getElementById("stat-matches").textContent = payload.dashboard.matchesFound;
  const lostTab = document.getElementById("browse-lost-tab-btn");
  const foundTab = document.getElementById("browse-found-tab-btn");
  if (lostTab) {
    lostTab.textContent = `Lost Items (${appState.lostItems.length})`;
  }
  if (foundTab) {
    foundTab.textContent = `Found Items (${appState.foundItems.length})`;
  }
  updateNotifBadge();
}

async function loadAppData() {
  const payload = await api("/api/bootstrap");
  applyBootstrap(payload);
  renderAll();
}

function initApp() {
  const user = appState.currentUser;
  document.getElementById("topbar-user").innerHTML = `Welcome, <strong>${user.name}</strong> · ${user.department || user.role}`;
  document.getElementById("dash-greeting").textContent = `Hello, ${user.name.split(" ")[0]} 👋`;
  document.getElementById("nav-admin").style.display = user.role === "admin" ? "flex" : "none";
  document.getElementById("admin-divider").style.display = user.role === "admin" ? "block" : "none";
  connectSocket();
  renderAll();
  goTo("app-screen");
  navTo("dashboard");
}

function connectSocket() {
  if (appState.socket || !appState.currentUser) {
    return;
  }
  const protocol = location.protocol === "https:" ? "wss" : "ws";
  appState.socket = new WebSocket(`${protocol}://${location.host}`);

  appState.socket.addEventListener("message", async (event) => {
    const payload = JSON.parse(event.data);
    if (payload.type !== "chat_message") {
      return;
    }
    const contactUserId = payload.contactUserId;
    if (!appState.conversations[contactUserId]) {
      appState.conversations[contactUserId] = [];
    }
    appState.conversations[contactUserId].push(payload.message);
    await loadAppData();
    if (appState.selectedChatUserId === contactUserId) {
      renderConversation(contactUserId);
    }
  });

  appState.socket.addEventListener("close", () => {
    appState.socket = null;
  });
}

function renderAll() {
  renderMatches();
  filterItems();
  renderMyItems();
  renderNotifications();
  renderContacts();
  renderAdmin();
}

function renderMatches() {
  const tbody = document.getElementById("recent-matches-tbody");
  if (!tbody) return;
  if (!appState.matches.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:var(--muted)">No strong matches yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = appState.matches
    .slice(0, 5)
    .map(
      (match) => `
      <tr>
        <td>${match.lostItemName}</td>
        <td>${match.foundItemName}</td>
        <td><strong style="color:${match.score >= 75 ? "var(--green)" : "var(--amber)"}">${Math.round(match.score)}%</strong></td>
        <td><span class="badge-status badge-${match.status}">${capitalize(match.status)}</span></td>
        <td>${match.createdAt}</td>
      </tr>`
    )
    .join("");
}

function renderGrid(containerId, items, type) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = items.length
    ? items
        .map(
          (item) => `
          <div class="item-card" onclick="openDetailModal('${type}', ${item.id})">
            <div class="item-img">${catEmoji[item.cat] || "📦"}</div>
            <div class="item-body">
              <div class="item-name">${item.name}</div>
              <div class="item-meta">
                <span>📁 ${item.cat}</span>
                <span>📍 ${item.loc}</span>
                <span>🎨 ${item.color}</span>
                ${item.brand ? `<span>🏷️ ${item.brand}</span>` : ""}
              </div>
              <div class="item-foot">
                <span class="badge-status badge-${item.status}">${capitalize(item.status)}</span>
                <span style="font-size:12px;color:var(--muted)">${item.date}</span>
              </div>
            </div>
          </div>`
        )
        .join("")
    : `<div class="card" style="color:var(--muted)">No items yet.</div>`;
}

function renderMyItems() {
  document.getElementById("my-lost-tbody").innerHTML = renderItemRows(appState.myLostItems);
  document.getElementById("my-found-tbody").innerHTML = renderItemRows(appState.myFoundItems);
}

function renderItemRows(items) {
  if (!items.length) {
    return `<tr><td colspan="6" style="color:var(--muted)">No items yet.</td></tr>`;
  }
  return items
    .map(
      (item) => `
      <tr>
        <td>${item.name}</td>
        <td>${item.cat}</td>
        <td>${item.loc}</td>
        <td>${item.date}</td>
        <td><span class="badge-status badge-${item.status}">${capitalize(item.status)}</span></td>
        <td>
          <button class="btn btn-ghost btn-sm" onclick="openDetailModal('${item.type}', ${item.id})">View</button>
          <button class="btn btn-red btn-sm" onclick="deleteItem('${item.type}', ${item.id})">Delete</button>
        </td>
      </tr>`
    )
    .join("");
}

function renderNotifications() {
  const list = document.getElementById("notif-list");
  if (!list) return;
  if (!appState.notifications.length) {
    list.innerHTML = `<div class="card" style="color:var(--muted)">No notifications yet.</div>`;
    return;
  }
  list.innerHTML = appState.notifications
    .map(
      (notification) => `
      <div class="notif-item ${notification.isRead ? "" : "unread"}" data-id="${notification.id}">
        <div class="notif-dot ${notification.isRead ? "read" : ""}"></div>
        <div style="flex:1">
          <div class="notif-msg"><strong>${notification.title}</strong> ${notification.message}</div>
          <div class="notif-time">${notification.createdAt}</div>
        </div>
        <button class="btn btn-ghost btn-sm" onclick="markRead(this)" style="${notification.isRead ? "visibility:hidden" : ""}">Mark Read</button>
      </div>`
    )
    .join("");
}

function renderAdmin() {
  if (!appState.admin) return;

  document.getElementById("admin-stat-lost").textContent = appState.admin.stats.totalLost;
  document.getElementById("admin-stat-found").textContent = appState.admin.stats.totalFound;
  document.getElementById("admin-stat-matches").textContent = appState.admin.stats.totalMatches;
  document.getElementById("admin-stat-claims").textContent = appState.admin.stats.totalClaims;
  document.getElementById("admin-stat-pending").textContent = appState.admin.stats.pendingClaims;

  document.getElementById("admin-activity-list").innerHTML = appState.admin.logs.length
    ? appState.admin.logs
        .slice(0, 5)
        .map(
          (log) => `<div style="display:flex;gap:10px;align-items:center;font-size:13px">
            <span style="font-size:18px">🕒</span>
            <div><strong>${log.adminName}</strong> ${log.action}<br><span style="color:var(--muted)">${log.createdAt}</span></div>
          </div>`
        )
        .join("")
    : `<div style="font-size:13px;color:var(--muted)">No activity yet.</div>`;

  document.getElementById("admin-claims-tbody").innerHTML = appState.admin.claims.length
    ? appState.admin.claims
        .map(
          (claim) => `
          <tr>
            <td>#C${String(claim.id).padStart(3, "0")}</td>
            <td>${claim.itemName}</td>
            <td>${claim.claimantName} (${claim.rollNumber})</td>
            <td style="max-width:200px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${claim.proof}</td>
            <td>${claim.createdAt}</td>
            <td><span class="badge-status badge-${claim.status}">${capitalize(claim.status)}</span></td>
            <td>${
              claim.status === "pending"
                ? `<button class="btn btn-green btn-sm" onclick="approveClaim(${claim.id})">Approve</button>
                   <button class="btn btn-red btn-sm" onclick="rejectClaim(${claim.id})">Reject</button>`
                : `<span style="font-size:13px;color:var(--muted)">${capitalize(claim.status)}</span>`
            }</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="7" style="color:var(--muted)">No claims yet.</td></tr>`;

  const adminUserSearch = document.getElementById("admin-user-search")?.value.trim().toLowerCase() || "";
  const adminRoleFilter = document.getElementById("admin-user-role-filter")?.value || "All Roles";
  const filteredUsers = appState.admin.users.filter((user) => {
    const haystack = `${user.name} ${user.email} ${user.roll_number} ${user.department || ""} ${user.role}`.toLowerCase();
    const matchesSearch = !adminUserSearch || haystack.includes(adminUserSearch);
    const matchesRole = adminRoleFilter === "All Roles" || capitalize(user.role) === adminRoleFilter;
    return matchesSearch && matchesRole;
  });

  document.getElementById("admin-users-tbody").innerHTML = filteredUsers.length
    ? filteredUsers.map(
      (user) => `
      <tr>
        <td>${user.role === "admin" ? `<strong>${user.name}</strong>` : user.name}</td>
        <td>${user.email}</td>
        <td>${user.roll_number}</td>
        <td>${user.department || "-"}</td>
        <td><span class="badge-status ${user.is_blocked ? "badge-rejected" : user.role === "admin" ? "" : "badge-active"}">${user.is_blocked ? `${capitalize(user.role)} · Blocked` : capitalize(user.role)}</span></td>
        <td>${new Date(user.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</td>
        <td>${
          user.role === "admin"
            ? `<span style="font-size:13px;color:var(--muted)">Protected</span>`
            : `<button class="btn btn-ghost btn-sm" onclick="toggleUserBlock(${user.id}, ${!user.is_blocked})">${user.is_blocked ? "Unblock" : "Block"}</button>
               <button class="btn btn-red btn-sm" onclick="deleteUser(${user.id}, '${escapeQuotes(user.name)}')">Delete</button>`
        }</td>
      </tr>`
    )
    .join("")
    : `<tr><td colspan="7" style="color:var(--muted)">No users match this filter.</td></tr>`;

  document.getElementById("admin-lost-items-tbody").innerHTML = renderAdminItems(appState.admin.items.lost);
  document.getElementById("admin-found-items-tbody").innerHTML = renderAdminItems(appState.admin.items.found);
  document.getElementById("admin-logs-tbody").innerHTML = appState.admin.logs.length
    ? appState.admin.logs
        .map(
          (log) => `
          <tr>
            <td>#L${String(log.id).padStart(3, "0")}</td>
            <td>${log.adminName}</td>
            <td>${log.action}</td>
            <td>${log.entityType}</td>
            <td>${log.createdAt}</td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="5" style="color:var(--muted)">No logs yet.</td></tr>`;
}

function renderAdminItems(items) {
  if (!items.length) {
    return `<tr><td colspan="7" style="color:var(--muted)">No items found.</td></tr>`;
  }
  return items
    .map(
      (item) => `
      <tr>
        <td>${item.name}</td>
        <td>${item.reporterName}</td>
        <td>${item.cat}</td>
        <td>${item.loc}</td>
        <td>${item.date}</td>
        <td><span class="badge-status badge-${item.status}">${capitalize(item.status)}</span></td>
        <td><button class="btn btn-red btn-sm" onclick="deleteItem('${item.type}', ${item.id})">Delete</button></td>
      </tr>`
    )
    .join("");
}

function renderContacts() {
  const container = document.getElementById("msg-convo-list");
  if (!container) return;
  const query = document.getElementById("msg-search")?.value.trim().toLowerCase() || "";
  const contacts = appState.contacts.filter((contact) => contact.name.toLowerCase().includes(query));

  container.innerHTML = contacts.length
    ? contacts
        .map(
          (contact) => `
          <div class="msg-convo ${appState.selectedChatUserId === contact.id ? "active" : ""}" onclick="selectConversation(${contact.id})">
            <div class="msg-avatar">${contact.initials}</div>
            <div class="msg-convo-info">
              <div class="name">${contact.name}</div>
              <div class="preview">${contact.preview}</div>
            </div>
          </div>`
        )
        .join("")
    : `<div style="padding:14px;color:var(--muted);font-size:13px">No registered users found.</div>`;
}

async function ensureChatReady() {
  if (!appState.contacts.length) {
    document.getElementById("msg-header").textContent = "No other registered users yet";
    document.getElementById("msg-body").innerHTML = `<div style="color:var(--muted)">Ask another user to register first.</div>`;
    return;
  }
  if (!appState.selectedChatUserId || !appState.contacts.some((contact) => contact.id === appState.selectedChatUserId)) {
    await selectConversation(appState.contacts[0].id);
  } else {
    renderContacts();
    renderConversation(appState.selectedChatUserId);
  }
}

async function selectConversation(userId) {
  appState.selectedChatUserId = Number(userId);
  renderContacts();
  if (!appState.conversations[userId]) {
    const payload = await api(`/api/chat/messages/${userId}`);
    appState.conversations[userId] = payload.messages;
  }
  renderConversation(userId);
}

function renderConversation(userId) {
  const contact = appState.contacts.find((entry) => entry.id === Number(userId));
  const messages = appState.conversations[userId] || [];
  document.getElementById("msg-header").textContent = contact
    ? `💬 ${contact.name} · ${contact.department}`
    : "Select a registered user to start chatting";
  document.getElementById("msg-body").innerHTML = messages.length
    ? messages
        .map(
          (message) => `
          <div>
            <div class="bubble ${message.direction}">${message.body}</div>
            <div class="bubble-time" style="font-size:10px;color:var(--muted);${message.direction === "me" ? "text-align:right;margin-right:4px" : "margin-left:4px"}">${message.time}</div>
          </div>`
        )
        .join("")
    : `<div style="color:var(--muted)">No messages yet.</div>`;
  const body = document.getElementById("msg-body");
  body.scrollTop = body.scrollHeight;
}

async function submitClaim() {
  const alertEl = document.getElementById("claim-alert");
  try {
    await api("/api/claims", {
      method: "POST",
      body: JSON.stringify({
        itemId: currentDetailId,
        proof: document.getElementById("claim-proof").value.trim()
      })
    });
    closeModal("claim-modal");
    showToast("Claim submitted! Admin will review it shortly.", "success");
    await loadAppData();
    navTo("notifications");
  } catch (error) {
    showAlert(alertEl, error.message);
  }
}

async function submitItem(type) {
  const prefix = type === "lost" ? "l" : "f";
  const alertEl = document.getElementById(type === "lost" ? "lost-alert" : "found-alert");
  try {
    const formData = new FormData();
    formData.append("type", type);
    formData.append("name", document.getElementById(`${prefix}-name`).value.trim());
    formData.append("category", document.getElementById(`${prefix}-cat`).value);
    formData.append("color", document.getElementById(`${prefix}-color`).value.trim());
    formData.append("brand", document.getElementById(`${prefix}-brand`).value.trim());
    formData.append("location", document.getElementById(`${prefix}-loc`).value);
    formData.append("dateReported", document.getElementById(`${prefix}-date`).value);
    formData.append("description", document.getElementById(`${prefix}-desc`).value.trim());
    const imageInput = document.getElementById(`${prefix}-img`);
    if (imageInput.files && imageInput.files[0]) {
      formData.append("image", imageInput.files[0]);
    }
    await api("/api/items/upload", { method: "POST", body: formData });
    clearReportForm(prefix);
    alertEl.classList.remove("show");
    showToast(`${capitalize(type)} item submitted successfully.`, "success");
    await loadAppData();
    navTo("dashboard");
  } catch (error) {
    showAlert(alertEl, error.message);
  }
}

async function submitLost() {
  await submitItem("lost");
}

async function submitFound() {
  await submitItem("found");
}

async function deleteItem(_type, id) {
  if (!confirm("Delete this item? This action cannot be undone.")) return;
  try {
    await api(`/api/items/${id}`, { method: "DELETE", body: JSON.stringify({}) });
    showToast("Item deleted successfully.", "info");
    await loadAppData();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function approveClaim(id) {
  await updateClaim(id, "approved");
}

async function rejectClaim(id) {
  await updateClaim(id, "rejected");
}

async function updateClaim(id, status) {
  try {
    await api(`/api/admin/claims/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status })
    });
    showToast(`Claim ${status}.`, "success");
    await loadAppData();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function toggleUserBlock(userId, blocked) {
  try {
    await api(`/api/admin/users/${userId}/block`, {
      method: "PATCH",
      body: JSON.stringify({ blocked })
    });
    showToast(`User ${blocked ? "blocked" : "unblocked"} successfully.`, "success");
    await loadAppData();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function deleteUser(userId, userName) {
  if (!confirm(`Delete ${userName}? This action cannot be undone.`)) {
    return;
  }
  try {
    await api(`/api/admin/users/${userId}`, {
      method: "DELETE",
      body: JSON.stringify({})
    });
    showToast("User deleted successfully.", "success");
    await loadAppData();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function markRead(button) {
  const item = button.closest(".notif-item");
  if (!item || !item.classList.contains("unread")) return;
  await api(`/api/notifications/${item.dataset.id}/read`, {
    method: "PATCH",
    body: JSON.stringify({})
  });
  await loadAppData();
}

async function markAllRead() {
  await api("/api/notifications/read-all", {
    method: "PATCH",
    body: JSON.stringify({})
  });
  await loadAppData();
  showToast("All notifications marked as read.", "success");
}

function updateNotifBadge() {
  const badge = document.getElementById("notif-badge");
  badge.textContent = appState.notifCount;
  badge.classList.toggle("hidden", appState.notifCount === 0);
}

function filterItems() {
  const query = document.getElementById("browse-search")?.value.trim().toLowerCase() || "";
  const category = document.getElementById("browse-category")?.value || "All Categories";
  const location = document.getElementById("browse-location")?.value || "All Locations";
  const color = document.getElementById("browse-color")?.value || "All Colors";
  const matchesFilter = (item) => {
    const haystack = `${item.name} ${item.desc} ${item.cat} ${item.loc} ${item.color} ${item.brand}`.toLowerCase();
    return (
      (!query || haystack.includes(query)) &&
      (category === "All Categories" || item.cat === category) &&
      (location === "All Locations" || item.loc === location) &&
      (color === "All Colors" || item.color.toLowerCase().includes(color.toLowerCase()))
    );
  };
  renderGrid("lost-items-grid", appState.lostItems.filter(matchesFilter), "lost");
  renderGrid("found-items-grid", appState.foundItems.filter(matchesFilter), "found");
}

function filterContacts() {
  renderContacts();
}

function filterAdminUsers() {
  renderAdmin();
}

async function sendMsg() {
  const input = document.getElementById("msg-input");
  const body = input.value.trim();
  if (!body || !appState.selectedChatUserId) return;
  if (!appState.socket || appState.socket.readyState !== WebSocket.OPEN) {
    showToast("Chat connection not ready. Please retry.", "error");
    return;
  }
  appState.socket.send(
    JSON.stringify({
      type: "send_chat",
      toUserId: appState.selectedChatUserId,
      body
    })
  );
  input.value = "";
}

function openDetailModal(type, id) {
  const item = [...appState.lostItems, ...appState.foundItems].find((entry) => entry.id === id && entry.type === type);
  if (!item) return;
  currentDetailId = id;
  document.getElementById("modal-item-name").textContent = item.name;
  document.getElementById("modal-item-sub").textContent = `${capitalize(type)} · ${item.cat} · ${item.loc}`;
  document.getElementById("modal-color").textContent = item.color || "-";
  document.getElementById("modal-brand").textContent = item.brand || "-";
  document.getElementById("modal-date").textContent = item.date;
  document.getElementById("modal-desc").textContent = item.desc || "No description provided.";
  document.getElementById("modal-status").innerHTML = `<span class="badge-status badge-${item.status}">${capitalize(item.status)}</span>`;
  const claimWrap = document.getElementById("modal-claim-btn-wrap");
  const claimButton = claimWrap.querySelector("button");
  const canClaim = type === "found" && item.status !== "claimed";
  claimWrap.style.display = canClaim ? "block" : "none";
  if (claimButton) {
    claimButton.textContent = item.status === "matched" ? "Claim This Matched Item" : "Claim This Item";
  }

  const imageWrap = document.getElementById("modal-item-img-wrap");
  if (item.imageData) {
    imageWrap.style.display = "block";
    document.getElementById("modal-item-img").src = item.imageData;
  } else {
    imageWrap.style.display = "none";
  }
  document.getElementById("detail-modal").classList.add("open");
}

function openClaimModal() {
  closeModal("detail-modal");
  document.getElementById("claim-proof").value = "";
  document.getElementById("claim-alert").classList.remove("show");
  document.getElementById("claim-modal").classList.add("open");
}

function closeModal(id) {
  document.getElementById(id).classList.remove("open");
}

function previewImg(input, previewId) {
  const preview = document.getElementById(previewId);
  if (input.files && input.files[0]) {
    const reader = new FileReader();
    reader.onload = (event) => {
      preview.src = event.target.result;
      preview.style.display = "block";
    };
    reader.readAsDataURL(input.files[0]);
  }
}

function clearReportForm(prefix) {
  ["name", "color", "brand", "desc"].forEach((suffix) => {
    document.getElementById(`${prefix}-${suffix}`).value = "";
  });
  document.getElementById(`${prefix}-date`).value = today();
  document.getElementById(`${prefix}-cat`).value = "";
  document.getElementById(`${prefix}-loc`).value = "";
  document.getElementById(`${prefix}-img`).value = "";
  document.getElementById(`${prefix}-preview`).style.display = "none";
}

function showAlert(el, message) {
  el.textContent = message;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 4000);
}

function showToast(message, type = "info") {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.className = `show toast-${type}`;
  setTimeout(() => {
    toast.className = "";
  }, 3200);
}

function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function escapeQuotes(value) {
  return String(value).replace(/'/g, "\\'");
}

function today() {
  return new Date().toISOString().split("T")[0];
}

document.querySelectorAll(".modal-overlay").forEach((overlay) => {
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) {
      overlay.classList.remove("open");
    }
  });
});

["l-date", "f-date"].forEach((id) => {
  const input = document.getElementById(id);
  if (input) input.value = today();
});

window.goTo = goTo;
window.navTo = navTo;
window.switchTab = switchTab;
window.doLogin = doLogin;
window.doRegister = doRegister;
window.doLogout = doLogout;
window.submitLost = submitLost;
window.submitFound = submitFound;
window.openDetailModal = openDetailModal;
window.openClaimModal = openClaimModal;
window.closeModal = closeModal;
window.submitClaim = submitClaim;
window.deleteItem = deleteItem;
window.approveClaim = approveClaim;
window.rejectClaim = rejectClaim;
window.markRead = markRead;
window.markAllRead = markAllRead;
window.previewImg = previewImg;
window.filterItems = filterItems;
window.filterContacts = filterContacts;
window.filterAdminUsers = filterAdminUsers;
window.sendMsg = sendMsg;
window.selectConversation = selectConversation;
window.selectConvo = selectConversation;
window.toggleUserBlock = toggleUserBlock;
window.deleteUser = deleteUser;

(async function bootstrap() {
  try {
    const payload = await api("/api/bootstrap");
    applyBootstrap(payload);
    initApp();
  } catch (_) {
    goTo("login-screen");
  }
})();
