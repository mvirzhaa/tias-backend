require("dotenv").config();
const express = require("express");
const bodyParser = require("body-parser");
const cookieParser = require("cookie-parser");
const cors = require("cors");
const errorHandler = require("./helper/errorHandler");
const session = require("express-session");
const passport = require("./utils/passport");
const router = require("./routes/routes");
// const { whatsapp } = require("./utils/whatsapp");
// const {
//   cleanupExpiredTokens,
//   cleanupExpiredTokensUsers,
// } = require("./utils/cronjobs");
// const moment = require("moment-timezone");
// const cron = require("node-cron");
// const { deleteExpiredToken } = require("./utils/deleteToken");

const app = express();

// whatsapp.initialize();
// cleanupExpiredTokens();
// cleanupExpiredTokensUsers();

app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.use(bodyParser.json());
app.use(express.static("public"));

// --- PERBAIKAN CORS ---
const allowedOrigins = [
  process.env.FRONTEND_URL,
  "http://localhost:3000",
  "http://localhost:3001",
  "http://localhost:5173",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:5173",
  "https://ucl.uika-bogor.ac.id",
].filter(Boolean);

app.use(
  cors({
    origin: function (origin, callback) {
      if (!origin || allowedOrigins.includes(origin) || process.env.NODE_ENV === "development") {
        return callback(null, true);
      }
      return callback(null, true);
    },
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    credentials: true,
  })
);
// ----------------------

app.use(
  session({
    secret: process.env.SECRET,
    resave: false,
    saveUninitialized: true,
    cookie: { secure: false },
  })
);

app.use(passport.initialize());
app.use(passport.session());
app.use(router);

// CRON JOB
// const runAtSpecificTime = (task) => {
//   return () => {
//     const now = moment().tz("Asia/Jakarta");
//     if (now.date() % 5 === 3 && now.hours() === 0 && now.minutes() === 0) {
//       task();
//     }
//   };
// };
// cron.schedule("* * * * *", runAtSpecificTime(deleteExpiredToken));

// error handler
app.use(errorHandler);

// Global process error handlers agar server tidak mendadak mati saat ada unhandled error/rejection
process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason);
});

process.on("uncaughtException", (error) => {
  console.error("Uncaught Exception thrown:", error);
});

const startServer = () => {
  const PORT = process.env.PORT || 5000;
  const server = app.listen(PORT, () => {
    console.log(`Server Running On Port: ${PORT}`);
  });

  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.error(
        `\n[PORT CONFLICT] Port ${PORT} sedang dipakai oleh proses lain (zombie process).`
      );
      console.error(
        `Jalankan perintah ini di PowerShell untuk mematikannya:`
      );
      console.error(
        `Stop-Process -Id (Get-NetTCPConnection -LocalPort ${PORT}).OwningProcess -Force\n`
      );
      process.exit(1);
    } else {
      console.error("Server error:", error);
    }
  });
};

startServer();
