const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
const express = require("express");
const session = require("express-session");
const multer = require("multer");
const mysql = require("mysql2/promise");
const { WebSocketServer } = require("ws");
require("dotenv").config();

function requiredEnv(name) {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`${name} environment variable is required.`);
  }
  return value;
}

const app = express();
const port = Number(process.env.PORT || 3000);
const uploadsDir = process.env.UPLOADS_DIR
  ? path.resolve(process.env.UPLOADS_DIR)
  : path.join(__dirname, "uploads");
let pool;

const dbConfig = {
  host: requiredEnv("DB_HOST"),
  port: Number(process.env.DB_PORT || 3306),
  user: requiredEnv("DB_USER"),
  password: requiredEnv("DB_PASSWORD"),
  database: requiredEnv("DB_NAME"),
  waitForConnections: true,
  connectionLimit: 10,
  ssl: process.env.DB_SSL === "true" ? { rejectUnauthorized: false } : undefined
};

const sessionSecret = requiredEnv("SESSION_SECRET");
if (sessionSecret.length < 32 || /^(generate_|replace_|your_)/i.test(sessionSecret)) {
  throw new Error("SESSION_SECRET must be a unique random value with at least 32 characters.");
}

const liveSockets = new Map();

if (process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}

fs.mkdirSync(uploadsDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadsDir),
  filename: (_req, file, cb) => {
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname || "").toLowerCase()}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, file.mimetype.startsWith("image/"))
});

const sessionMiddleware = session({
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production"
  }
});

app.use(express.json({ limit: "10mb" }));
app.use(sessionMiddleware);
app.use(express.static(__dirname));
app.use("/uploads", express.static(uploadsDir));

function hashPassword(password) {
  return crypto.createHash("sha256").update(password).digest("hex");
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(value) {
  return new Set(normalizeText(value).split(" ").filter(Boolean));
}

function jaccardSimilarity(a, b) {
  const tokensA = tokenize(a);
  const tokensB = tokenize(b);
  if (!tokensA.size || !tokensB.size) {
    return 0;
  }
  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) {
      intersection += 1;
    }
  }
  return intersection / new Set([...tokensA, ...tokensB]).size;
}

function compareLooseText(a, b) {
  const normalizedA = normalizeText(a);
  const normalizedB = normalizeText(b);
  if (!normalizedA || !normalizedB) {
    return 0;
  }
  if (normalizedA === normalizedB) {
    return 1;
  }
  if (normalizedA.includes(normalizedB) || normalizedB.includes(normalizedA)) {
    return 0.85;
  }
  return jaccardSimilarity(normalizedA, normalizedB);
}

function dateScore(a, b) {
  const diffDays = Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 86400000;
  if (diffDays <= 1) return 1;
  if (diffDays <= 3) return 0.7;
  if (diffDays <= 7) return 0.4;
  if (diffDays <= 14) return 0.2;
  return 0;
}

function computeMatchDetails(lostItem, foundItem) {
  const categorySimilarity = lostItem.category === foundItem.category ? 1 : 0;
  const colorSimilarity = compareLooseText(lostItem.color, foundItem.color);
  const brandSimilarity = compareLooseText(lostItem.brand, foundItem.brand);
  const locationSimilarity = compareLooseText(lostItem.location, foundItem.location);
  const titleSimilarity = compareLooseText(lostItem.name, foundItem.name);
  const descriptionSimilarity = compareLooseText(lostItem.description, foundItem.description);
  const timingSimilarity = dateScore(lostItem.date_reported, foundItem.date_reported);

  const score =
    categorySimilarity * 25 +
    colorSimilarity * 15 +
    brandSimilarity * 10 +
    locationSimilarity * 15 +
    titleSimilarity * 20 +
    descriptionSimilarity * 10 +
    timingSimilarity * 5;

  return {
    score: Number(score.toFixed(2)),
    breakdown: {
      category: Number((categorySimilarity * 25).toFixed(2)),
      color: Number((colorSimilarity * 15).toFixed(2)),
      brand: Number((brandSimilarity * 10).toFixed(2)),
      location: Number((locationSimilarity * 15).toFixed(2)),
      title: Number((titleSimilarity * 20).toFixed(2)),
      description: Number((descriptionSimilarity * 10).toFixed(2)),
      timing: Number((timingSimilarity * 5).toFixed(2))
    }
  };
}

function formatDate(dateValue) {
  return new Date(dateValue).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric"
  });
}

function formatDateTime(dateValue) {
  return new Date(dateValue).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}

function itemToClient(row) {
  return {
    id: row.id,
    userId: row.user_id,
    reporterName: row.reporter_name,
    type: row.type,
    name: row.name,
    cat: row.category,
    color: row.color,
    brand: row.brand || "",
    loc: row.location,
    date: formatDate(row.date_reported),
    rawDate: row.date_reported,
    status: row.status,
    desc: row.description,
    imageData: row.image_path ? `/uploads/${path.basename(row.image_path)}` : ""
  };
}

function notificationToClient(row) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    message: row.message,
    isRead: Boolean(row.is_read),
    createdAt: formatDateTime(row.created_at)
  };
}

function messageToClient(row, currentUserId) {
  return {
    id: row.id,
    senderId: row.sender_id,
    receiverId: row.receiver_id,
    body: row.body,
    direction: row.sender_id === currentUserId ? "me" : "them",
    createdAt: formatDateTime(row.created_at),
    time: new Date(row.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  };
}

async function initializeDatabase() {
  const bootstrapPool = mysql.createPool({
    ...dbConfig,
    multipleStatements: true
  });

  const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  await bootstrapPool.query(schema);
  try {
    await bootstrapPool.query("ALTER TABLE items ADD COLUMN image_path VARCHAR(255) NULL AFTER image_data");
  } catch (error) {
    if (!String(error.message || "").includes("Duplicate column name")) {
      throw error;
    }
  }
  try {
    await bootstrapPool.query("ALTER TABLE users MODIFY COLUMN role ENUM('student','staff','admin') NOT NULL DEFAULT 'student'");
  } catch (error) {
    if (!String(error.message || "").includes("Data truncated")) {
      throw error;
    }
  }
  try {
    await bootstrapPool.query("ALTER TABLE users ADD COLUMN is_blocked TINYINT(1) NOT NULL DEFAULT 0 AFTER role");
  } catch (error) {
    if (!String(error.message || "").includes("Duplicate column name")) {
      throw error;
    }
  }
  await bootstrapPool.end();

  pool = mysql.createPool(dbConfig);
  await pool.query("SELECT 1");
  await cleanupDemoData();
  await rebuildMatches();
}

async function cleanupDemoData() {
  const demoEmails = ["student@college.com", "priya@college.edu", "amit@college.edu", "neha@college.edu"];
  const demoItemNames = [
    "HP Laptop (Black)",
    "Student ID Card",
    "Blue Water Bottle",
    "AirPods Pro",
    "Grey Backpack",
    "Physics Textbook",
    "Black Wallet",
    "Keys (Honda)",
    "Denim Jacket",
    "Scientific Calculator",
    "Umbrella",
    "Black HP Laptop",
    "Honda Bike Keys"
  ];

  if (demoEmails.length) {
    await pool.query(
      `DELETE FROM users WHERE email IN (${demoEmails.map(() => "?").join(",")})`,
      demoEmails
    );
  }
  if (demoItemNames.length) {
    await pool.query(
      `DELETE FROM items WHERE name IN (${demoItemNames.map(() => "?").join(",")})`,
      demoItemNames
    );
  }
  await pool.query(
    `DELETE FROM users
     WHERE email LIKE 'chatuser%@college.edu'
        OR email LIKE 'userone%@college.edu'
        OR email LIKE 'usertwo%@college.edu'
        OR email LIKE 'notifyone%@college.edu'
        OR email LIKE 'notifytwo%@college.edu'`
  );
  await pool.query("DELETE FROM activity_logs WHERE action = 'Initial seed completed'");
}

async function getUserById(userId) {
  const [rows] = await pool.query(
    "SELECT id, name, email, roll_number, phone, department, role, is_blocked, created_at FROM users WHERE id = ?",
    [userId]
  );
  return rows[0] || null;
}

async function fetchItems(whereClause = "", params = []) {
  const [rows] = await pool.query(
    `SELECT items.*, users.name AS reporter_name
     FROM items
     JOIN users ON users.id = items.user_id
     ${whereClause}
     ORDER BY items.created_at DESC`,
    params
  );
  return rows.map(itemToClient);
}

async function fetchClaims() {
  const [rows] = await pool.query(
    `SELECT claims.id, claims.proof, claims.status, claims.created_at, claims.user_id,
            users.name AS claimant_name, users.roll_number,
            items.name AS item_name, items.id AS item_id
     FROM claims
     JOIN users ON users.id = claims.user_id
     JOIN items ON items.id = claims.item_id
     ORDER BY claims.created_at DESC`
  );
  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    itemId: row.item_id,
    itemName: row.item_name,
    claimantName: row.claimant_name,
    rollNumber: row.roll_number,
    proof: row.proof,
    status: row.status,
    createdAt: formatDate(row.created_at)
  }));
}

async function fetchLogs() {
  const [rows] = await pool.query(
    `SELECT activity_logs.id, activity_logs.action, activity_logs.entity_type, activity_logs.entity_id,
            activity_logs.created_at, users.name AS admin_name
     FROM activity_logs
     LEFT JOIN users ON users.id = activity_logs.admin_user_id
     ORDER BY activity_logs.created_at DESC
     LIMIT 25`
  );
  return rows.map((row) => ({
    id: row.id,
    adminName: row.admin_name || "System",
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    createdAt: formatDateTime(row.created_at)
  }));
}

async function fetchNotifications(userId) {
  const [rows] = await pool.query(
    `SELECT id, type, title, message, is_read, created_at
     FROM notifications
     WHERE user_id = ?
     ORDER BY created_at DESC
     LIMIT 25`,
    [userId]
  );
  return rows.map(notificationToClient);
}

async function unreadNotificationCount(userId) {
  const [rows] = await pool.query(
    "SELECT COUNT(*) AS unread_count FROM notifications WHERE user_id = ? AND is_read = 0",
    [userId]
  );
  return Number(rows[0]?.unread_count || 0);
}

async function createNotification(userId, type, title, message, refKey) {
  await pool.query(
    `INSERT IGNORE INTO notifications (user_id, type, title, message, ref_key)
     VALUES (?, ?, ?, ?, ?)`,
    [userId, type, title, message, refKey]
  );
}

async function fetchMatches(limit = 10, userId = null) {
  const whereClause = userId ? "WHERE lost_items.user_id = ? OR found_items.user_id = ?" : "";
  const params = userId ? [userId, userId, limit] : [limit];
  const [rows] = await pool.query(
    `SELECT matches.id, matches.score, matches.created_at,
            lost_items.id AS lost_id, lost_items.name AS lost_name, lost_items.status AS lost_status,
            found_items.id AS found_id, found_items.name AS found_name, found_items.status AS found_status
     FROM matches
     JOIN items AS lost_items ON lost_items.id = matches.lost_item_id
     JOIN items AS found_items ON found_items.id = matches.found_item_id
     ${whereClause}
     ORDER BY matches.score DESC, matches.updated_at DESC
     LIMIT ?`,
    params
  );

  return rows.map((row) => ({
    id: row.id,
    lostItemId: row.lost_id,
    lostItemName: row.lost_name,
    foundItemId: row.found_id,
    foundItemName: row.found_name,
    score: Number(row.score),
    status:
      row.lost_status === "claimed" || row.found_status === "claimed"
        ? "claimed"
        : row.lost_status === "matched" || row.found_status === "matched"
          ? "matched"
          : "pending",
    createdAt: formatDateTime(row.created_at)
  }));
}

async function syncItemStatuses() {
  await pool.query(
    `UPDATE items
     SET status = CASE WHEN type = 'lost' THEN 'active' ELSE 'unclaimed' END
     WHERE status <> 'claimed'`
  );

  await pool.query(
    `UPDATE items
     SET status = 'matched'
     WHERE status <> 'claimed'
       AND id IN (
         SELECT item_id FROM claims WHERE status = 'pending'
         UNION
         SELECT lost_item_id FROM matches
         UNION
         SELECT found_item_id FROM matches
       )`
  );

  await pool.query(
    `UPDATE items
     SET status = 'claimed'
     WHERE id IN (SELECT item_id FROM claims WHERE status = 'approved')`
  );
}

async function rebuildMatches() {
  const [items] = await pool.query(
    "SELECT id, user_id, type, name, category, color, brand, location, date_reported, description FROM items"
  );

  const lostItems = items.filter((item) => item.type === "lost");
  const foundItems = items.filter((item) => item.type === "found");
  const threshold = 55;
  const validPairs = new Set();

  for (const lostItem of lostItems) {
    for (const foundItem of foundItems) {
      const details = computeMatchDetails(lostItem, foundItem);
      const pairKey = `${lostItem.id}:${foundItem.id}`;
      if (details.score >= threshold) {
        validPairs.add(pairKey);
        const [result] = await pool.query(
          `INSERT INTO matches (lost_item_id, found_item_id, score, breakdown)
           VALUES (?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE score = VALUES(score), breakdown = VALUES(breakdown)`,
          [lostItem.id, foundItem.id, details.score, JSON.stringify(details.breakdown)]
        );

        if (result.affectedRows === 1) {
          await createNotification(
            lostItem.user_id,
            "match",
            "Match Found",
            `Possible match found for ${lostItem.name} with ${foundItem.name} (${Math.round(details.score)}%).`,
            `match-${lostItem.id}-${foundItem.id}-${lostItem.user_id}`
          );
          await createNotification(
            foundItem.user_id,
            "match",
            "Match Found",
            `Possible owner match found for ${foundItem.name} with ${lostItem.name} (${Math.round(details.score)}%).`,
            `match-${lostItem.id}-${foundItem.id}-${foundItem.user_id}`
          );
        }
      }
    }
  }

  const [existing] = await pool.query("SELECT id, lost_item_id, found_item_id FROM matches");
  for (const match of existing) {
    if (!validPairs.has(`${match.lost_item_id}:${match.found_item_id}`)) {
      await pool.query("DELETE FROM matches WHERE id = ?", [match.id]);
    }
  }

  await syncItemStatuses();
}

async function fetchContacts(userId) {
  const [rows] = await pool.query(
    `SELECT users.id, users.name, users.department, users.role,
            last_message.body AS preview, last_message.created_at AS last_message_at,
            last_message.sender_id
     FROM users
     LEFT JOIN (
       SELECT m1.*
       FROM messages m1
       JOIN (
         SELECT LEAST(sender_id, receiver_id) AS user_a,
                GREATEST(sender_id, receiver_id) AS user_b,
                MAX(id) AS max_id
         FROM messages
         WHERE sender_id = ? OR receiver_id = ?
         GROUP BY LEAST(sender_id, receiver_id), GREATEST(sender_id, receiver_id)
       ) grouped
         ON grouped.max_id = m1.id
     ) AS last_message
       ON (
         (last_message.sender_id = users.id AND last_message.receiver_id = ?)
         OR
         (last_message.receiver_id = users.id AND last_message.sender_id = ?)
       )
     WHERE users.id <> ? AND users.is_blocked = 0
     ORDER BY COALESCE(last_message.created_at, users.created_at) DESC, users.name ASC`,
    [userId, userId, userId, userId, userId]
  );

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    department: row.department || row.role,
    preview: row.preview || "No messages yet",
    time: row.last_message_at ? formatDateTime(row.last_message_at) : "",
    initials: row.name.split(" ").map((part) => part[0]).join("").slice(0, 2).toUpperCase()
  }));
}

async function fetchConversation(userId, otherUserId) {
  const [rows] = await pool.query(
    `SELECT id, sender_id, receiver_id, body, created_at
     FROM messages
     WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
     ORDER BY created_at ASC, id ASC`,
    [userId, otherUserId, otherUserId, userId]
  );
  return rows.map((row) => messageToClient(row, userId));
}

async function insertMessage(senderId, receiverId, body) {
  const [result] = await pool.query(
    "INSERT INTO messages (sender_id, receiver_id, body) VALUES (?, ?, ?)",
    [senderId, receiverId, body]
  );
  const [rows] = await pool.query("SELECT * FROM messages WHERE id = ?", [result.insertId]);
  return rows[0];
}

async function logActivity(adminUserId, action, entityType, entityId = null) {
  await pool.query(
    "INSERT INTO activity_logs (admin_user_id, action, entity_type, entity_id) VALUES (?, ?, ?, ?)",
    [adminUserId, action, entityType, entityId]
  );
}

function sendSocketEvent(userId, payload) {
  const sockets = liveSockets.get(userId);
  if (!sockets) {
    return;
  }
  for (const socket of sockets) {
    if (socket.readyState === 1) {
      socket.send(JSON.stringify(payload));
    }
  }
}

async function buildBootstrap(userId) {
  const user = await getUserById(userId);
  const matchPromise = user.role === "admin" ? fetchMatches(10) : fetchMatches(10, userId);
  const [lostItems, foundItems, myItems, claims, matches, notifications, notifCount, contacts] = await Promise.all([
    fetchItems("WHERE items.type = 'lost'"),
    fetchItems("WHERE items.type = 'found'"),
    fetchItems("WHERE items.user_id = ?", [userId]),
    fetchClaims(),
    matchPromise,
    fetchNotifications(userId),
    unreadNotificationCount(userId),
    fetchContacts(userId)
  ]);

  const myLostItems = myItems.filter((item) => item.type === "lost");
  const myFoundItems = myItems.filter((item) => item.type === "found");
  const pendingClaims = claims.filter((claim) =>
    claim.status === "pending" && (user.role === "admin" || claim.userId === userId)
  );

  const payload = {
    user,
    items: {
      lost: lostItems,
      found: foundItems,
      mine: {
        lost: myLostItems,
        found: myFoundItems
      }
    },
    dashboard: {
      myLostCount: myLostItems.length,
      myFoundCount: myFoundItems.length,
      pendingClaims: pendingClaims.length,
      matchesFound: matches.length
    },
    matches,
    notifications,
    notificationCount: notifCount,
    chat: {
      contacts
    }
  };

  if (user.role === "admin") {
    const [users, logs] = await Promise.all([
      pool.query("SELECT id, name, email, roll_number, department, role, is_blocked, created_at FROM users ORDER BY created_at DESC"),
      fetchLogs()
    ]);

    payload.admin = {
      users: users[0],
      claims,
      logs,
      matches: await fetchMatches(25),
      items: {
        lost: lostItems,
        found: foundItems
      },
      stats: {
        totalLost: lostItems.length,
        totalFound: foundItems.length,
        totalMatches: (await fetchMatches(1000)).length,
        totalClaims: claims.length,
        pendingClaims: claims.filter((claim) => claim.status === "pending").length
      }
    };
  }

  return payload;
}

function requireAuth(req, res, next) {
  if (!req.session.userId) {
    return res.status(401).json({ message: "Please sign in first." });
  }
  next();
}

async function requireActiveAccount(req, res, next) {
  const user = await getUserById(req.session.userId);
  if (!user) {
    req.session.destroy(() => res.status(401).json({ message: "Account not found." }));
    return;
  }
  if (user.is_blocked) {
    req.session.destroy(() => res.status(403).json({ message: "Your account has been blocked by admin." }));
    return;
  }
  next();
}

function requireAdmin(req, res, next) {
  if (req.session.role !== "admin") {
    return res.status(403).json({ message: "Admin access required." });
  }
  next();
}

app.get("/api/bootstrap", requireAuth, requireActiveAccount, async (req, res) => {
  try {
    res.json(await buildBootstrap(req.session.userId));
  } catch (error) {
    res.status(500).json({ message: "Could not load dashboard data.", details: error.message });
  }
});

app.get("/api/chat/messages/:userId", requireAuth, requireActiveAccount, async (req, res) => {
  const otherUserId = Number(req.params.userId);
  try {
    const otherUser = await getUserById(otherUserId);
    if (!otherUser || otherUser.id === req.session.userId) {
      return res.status(404).json({ message: "User not found." });
    }
    res.json({
      contact: {
        id: otherUser.id,
        name: otherUser.name,
        department: otherUser.department || otherUser.role
      },
      messages: await fetchConversation(req.session.userId, otherUserId)
    });
  } catch (error) {
    res.status(500).json({ message: "Could not load messages.", details: error.message });
  }
});

app.post("/api/auth/register", async (req, res) => {
  const { name, roll, email, phone, dept, role, password } = req.body;
  if (!name || !roll || !email || !phone || !dept || !password) {
    return res.status(400).json({ message: "All fields are required." });
  }
  const safeRole = role === "staff" ? "staff" : "student";

  try {
    const [existing] = await pool.query("SELECT id FROM users WHERE email = ? OR roll_number = ?", [email, roll]);
    if (existing.length > 0) {
      return res.status(409).json({ message: "Email or roll number already exists." });
    }

    await pool.query(
      `INSERT INTO users (name, email, password_hash, roll_number, phone, department, role)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [name, email, hashPassword(password), roll, phone, dept, safeRole]
    );
    res.status(201).json({ message: "Account created successfully. You can sign in now." });
  } catch (error) {
    res.status(500).json({ message: "Could not create account.", details: error.message });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ message: "Email and password are required." });
  }

  try {
    const [rows] = await pool.query("SELECT id, role, password_hash, is_blocked FROM users WHERE email = ?", [email]);
    const user = rows[0];
    if (!user || user.password_hash !== hashPassword(password)) {
      return res.status(401).json({ message: "Invalid email or password." });
    }
    if (user.is_blocked) {
      return res.status(403).json({ message: "Your account has been blocked by admin." });
    }

    req.session.userId = user.id;
    req.session.role = user.role;
    req.session.save(async () => {
      res.json(await buildBootstrap(user.id));
    });
  } catch (error) {
    res.status(500).json({ message: "Login failed.", details: error.message });
  }
});

app.post("/api/auth/logout", requireAuth, (req, res) => {
  req.session.destroy(() => res.json({ message: "Logged out." }));
});

app.post("/api/items/upload", requireAuth, requireActiveAccount, upload.single("image"), async (req, res) => {
  const { type, name, category, color, brand, location, dateReported, description } = req.body;
  if (!type || !name || !category || !color || !location || !dateReported || !description) {
    return res.status(400).json({ message: "Please fill all required fields." });
  }

  try {
    const [result] = await pool.query(
      `INSERT INTO items
       (user_id, type, name, category, color, brand, location, date_reported, description, image_path, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.session.userId,
        type,
        name,
        category,
        color,
        brand || "",
        location,
        dateReported,
        description,
        req.file ? req.file.filename : null,
        type === "lost" ? "active" : "unclaimed"
      ]
    );

    await createNotification(
      req.session.userId,
      "report",
      type === "lost" ? "Lost Item Submitted" : "Found Item Submitted",
      `${name} was added successfully to the portal.`,
      `report-${type}-${result.insertId}-${req.session.userId}`
    );
    if (req.session.role === "admin") {
      await logActivity(req.session.userId, `Created ${type} item ${name}`, "items", result.insertId);
    }
    await rebuildMatches();

    res.status(201).json({ message: `${type === "lost" ? "Lost" : "Found"} item saved successfully.` });
  } catch (error) {
    res.status(500).json({ message: "Could not save item.", details: error.message });
  }
});

app.delete("/api/items/:id", requireAuth, requireActiveAccount, async (req, res) => {
  const itemId = Number(req.params.id);
  try {
    const [rows] = await pool.query("SELECT * FROM items WHERE id = ?", [itemId]);
    const item = rows[0];
    if (!item) {
      return res.status(404).json({ message: "Item not found." });
    }
    if (item.user_id !== req.session.userId && req.session.role !== "admin") {
      return res.status(403).json({ message: "You cannot delete this item." });
    }

    await pool.query("DELETE FROM items WHERE id = ?", [itemId]);
    if (req.session.role === "admin") {
      await logActivity(req.session.userId, `Deleted item ${item.name}`, "items", itemId);
    }
    await rebuildMatches();
    res.json({ message: "Item deleted successfully." });
  } catch (error) {
    res.status(500).json({ message: "Could not delete item.", details: error.message });
  }
});

app.post("/api/claims", requireAuth, requireActiveAccount, async (req, res) => {
  const { itemId, proof } = req.body;
  if (!itemId || !proof) {
    return res.status(400).json({ message: "Proof is required." });
  }

  try {
    const [rows] = await pool.query("SELECT * FROM items WHERE id = ? AND type = 'found'", [itemId]);
    const item = rows[0];
    if (!item) {
      return res.status(404).json({ message: "Found item not found." });
    }
    if (item.user_id === req.session.userId) {
      return res.status(400).json({ message: "You cannot claim your own item." });
    }

    const [existing] = await pool.query(
      "SELECT id FROM claims WHERE item_id = ? AND user_id = ? AND status = 'pending'",
      [itemId, req.session.userId]
    );
    if (existing.length) {
      return res.status(409).json({ message: "You already have a pending claim for this item." });
    }

    await pool.query("INSERT INTO claims (item_id, user_id, proof, status) VALUES (?, ?, ?, 'pending')", [
      itemId,
      req.session.userId,
      proof
    ]);
    await createNotification(
      req.session.userId,
      "claim",
      "Claim Submitted",
      `Your claim for ${item.name} has been submitted for admin review.`,
      `claim-submitted-${itemId}-${req.session.userId}`
    );
    await createNotification(
      item.user_id,
      "claim",
      "New Claim Received",
      `A claim was submitted for ${item.name}.`,
      `claim-received-${itemId}-${item.user_id}-${req.session.userId}`
    );
    await syncItemStatuses();
    res.status(201).json({ message: "Claim submitted for admin review." });
  } catch (error) {
    res.status(500).json({ message: "Could not submit claim.", details: error.message });
  }
});

app.patch("/api/admin/claims/:id", requireAuth, requireAdmin, async (req, res) => {
  const claimId = Number(req.params.id);
  const { status } = req.body;
  if (!["approved", "rejected"].includes(status)) {
    return res.status(400).json({ message: "Invalid claim status." });
  }

  try {
    const [claimRows] = await pool.query(
      `SELECT claims.user_id, claims.item_id, items.user_id AS owner_id, items.name
       FROM claims
       JOIN items ON items.id = claims.item_id
       WHERE claims.id = ?`,
      [claimId]
    );
    const claim = claimRows[0];
    if (!claim) {
      return res.status(404).json({ message: "Claim not found." });
    }

    await pool.query("UPDATE claims SET status = ? WHERE id = ?", [status, claimId]);
    await syncItemStatuses();
    await createNotification(
      claim.user_id,
      "claim",
      status === "approved" ? "Claim Approved" : "Claim Rejected",
      `Your claim for ${claim.name} was ${status}.`,
      `claim-${status}-${claimId}-${claim.user_id}`
    );
    await createNotification(
      claim.owner_id,
      "claim",
      "Claim Updated",
      `A claim for ${claim.name} was ${status}.`,
      `claim-owner-${status}-${claimId}-${claim.owner_id}`
    );
    await logActivity(req.session.userId, `Claim ${claimId} marked ${status}`, "claims", claimId);
    res.json({ message: `Claim ${status}.` });
  } catch (error) {
    res.status(500).json({ message: "Could not update claim.", details: error.message });
  }
});

app.patch("/api/notifications/:id/read", requireAuth, requireActiveAccount, async (req, res) => {
  await pool.query("UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?", [
    Number(req.params.id),
    req.session.userId
  ]);
  res.json({ message: "Notification marked as read." });
});

app.patch("/api/notifications/read-all", requireAuth, requireActiveAccount, async (req, res) => {
  await pool.query("UPDATE notifications SET is_read = 1 WHERE user_id = ?", [req.session.userId]);
  res.json({ message: "All notifications marked as read." });
});

app.patch("/api/admin/users/:id/block", requireAuth, requireActiveAccount, requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);
  const blocked = Boolean(req.body?.blocked);

  try {
    const [rows] = await pool.query(
      "SELECT id, role, name, is_blocked FROM users WHERE id = ?",
      [userId]
    );
    const targetUser = rows[0];
    if (!targetUser) {
      return res.status(404).json({ message: "User not found." });
    }
    if (targetUser.role === "admin") {
      return res.status(403).json({ message: "Admin accounts are protected." });
    }

    await pool.query("UPDATE users SET is_blocked = ? WHERE id = ?", [blocked ? 1 : 0, userId]);
    await logActivity(
      req.session.userId,
      `${blocked ? "Blocked" : "Unblocked"} user ${targetUser.name}`,
      "users",
      userId
    );
    res.json({ message: `User ${blocked ? "blocked" : "unblocked"} successfully.` });
  } catch (error) {
    res.status(500).json({ message: "Could not update user status.", details: error.message });
  }
});

app.delete("/api/admin/users/:id", requireAuth, requireActiveAccount, requireAdmin, async (req, res) => {
  const userId = Number(req.params.id);

  try {
    const [rows] = await pool.query(
      "SELECT id, role, name FROM users WHERE id = ?",
      [userId]
    );
    const targetUser = rows[0];
    if (!targetUser) {
      return res.status(404).json({ message: "User not found." });
    }
    if (targetUser.role === "admin") {
      return res.status(403).json({ message: "Admin accounts are protected." });
    }

    await pool.query("DELETE FROM users WHERE id = ?", [userId]);
    await logActivity(req.session.userId, `Deleted user ${targetUser.name}`, "users", userId);
    await rebuildMatches();
    res.json({ message: "User deleted successfully." });
  } catch (error) {
    res.status(500).json({ message: "Could not delete user.", details: error.message });
  }
});

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok" });
  } catch (_error) {
    res.status(503).json({ status: "unavailable" });
  }
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "lost_and_found_portal.html"));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  sessionMiddleware(req, {}, async () => {
    if (!req.session || !req.session.userId) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.userId = req.session.userId;
      wss.emit("connection", ws, req);
    });
  });
});

wss.on("connection", (ws) => {
  const userId = ws.userId;
  if (!liveSockets.has(userId)) {
    liveSockets.set(userId, new Set());
  }
  liveSockets.get(userId).add(ws);

  ws.on("message", async (rawData) => {
    try {
      const payload = JSON.parse(rawData.toString());
      if (payload.type !== "send_chat") {
        return;
      }
      const body = String(payload.body || "").trim();
      const toUserId = Number(payload.toUserId);
      if (!body || !toUserId || toUserId === userId) {
        return;
      }

      const recipient = await getUserById(toUserId);
      if (!recipient) {
        return;
      }

      const messageRow = await insertMessage(userId, toUserId, body);
      const senderView = messageToClient(messageRow, userId);
      const receiverView = messageToClient(messageRow, toUserId);

      await createNotification(
        toUserId,
        "message",
        "New Message",
        `${(await getUserById(userId)).name} sent you a message.`,
        `message-${messageRow.id}-${toUserId}`
      );

      sendSocketEvent(userId, { type: "chat_message", contactUserId: toUserId, message: senderView });
      sendSocketEvent(toUserId, { type: "chat_message", contactUserId: userId, message: receiverView });
    } catch (_error) {
      // Ignore malformed socket payloads.
    }
  });

  ws.on("close", () => {
    const sockets = liveSockets.get(userId);
    if (!sockets) {
      return;
    }
    sockets.delete(ws);
    if (!sockets.size) {
      liveSockets.delete(userId);
    }
  });
});

async function startServer() {
  try {
    await initializeDatabase();
    server.listen(port, () => {
      console.log(`Lost & Found Portal running on http://localhost:${port}`);
    });
  } catch (error) {
    console.error(`Could not start server: ${error.message}`);
  }
}

startServer();
