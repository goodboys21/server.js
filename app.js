const express = require("express");
const multer = require("multer");
const cors = require("cors");
const bodyParser = require("body-parser");
const axios = require("axios");
const FormData = require("form-data");
const QRCode = require("qrcode");

const upload = multer();
const app = express();
const PORT = 3000;

// ==================================================
// CONFIG GITHUB DATABASE
// ==================================================
const GITHUB_TOKEN = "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";
const GITHUB_USER = "goodboys21";
const GITHUB_REPO = "goodpay-db";
const GITHUB_PENDING_FILE = "pending.json";
const GITHUB_COUNTER_FILE = "counter.json";
const GITHUB_API = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents`;

// ==================================================
// CONFIG GITHUB STORAGE (UPLOAD RAW)
// ==================================================
const STORAGE_USER = "bagus-api";
const STORAGE_REPO = "storage";
const STORAGE_BRANCH = "main";
const STORAGE_TOKEN_URL = "https://json.link/RqiRdVnRL0.json";

// ==================================================
// CONFIG QRIS API
// ==================================================
const QRIS_STATIS = "00020101021126670016COM.NOBUBANK.WWW01189360050300000903190214261012000018000303UMI51440014ID.CO.QRIS.WWW0215ID10266146760330303UMI5204481253033605802ID5913GOOD DIGICELL6008PEMALANG61055236562070703A016304F6AB";

app.use(cors());
app.use(bodyParser.json());
app.use(express.json({ limit: "100mb" }));
app.use(express.urlencoded({ extended: true }));

// ==================================================
// FUNGSI LOKAL: KONVERSI QRIS DINAMIS & CRC16
// ==================================================
function convertCRC16(str) {
  let crc = 0xFFFF;
  for (let c = 0; c < str.length; c++) {
    crc ^= str.charCodeAt(c) << 8;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x8000) ? (crc << 1) ^ 0x1021 : crc << 1;
    }
  }
  return (crc & 0xFFFF).toString(16).toUpperCase().padStart(4, '0');
}

function createDynamicQRIS(qris, nominal) {
  let qrisData = qris.slice(0, -4).replace("010211", "010212");

  const [prefix, suffix] = qrisData.split("5802ID");
  const nominalStr = nominal.toString();
  const nominalData = "54" + String(nominalStr.length).padStart(2, '0') + nominalStr;

  const payload = `${prefix}${nominalData}5802ID${suffix}`;
  const crc = convertCRC16(payload);

  return payload + crc;
}

// ==================================================
// FUNGSI UPLOAD BUFFER KE GITHUB RAW
// ==================================================
async function uploadBufferToGitHubRaw(buffer, originalName) {
  const tokenRes = await axios.get(STORAGE_TOKEN_URL, { timeout: 10000 });
  const token = tokenRes.data?.token;
  if (!token) {
    throw new Error("Token storage GitHub tidak ditemukan");
  }

  const random = Array.from({ length: 12 }, () =>
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
      .charAt(Math.floor(Math.random() * 62))
  ).join("");

  const ext = originalName && originalName.includes(".")
    ? originalName.split(".").pop()
    : "png";

  const finalName = `${random}.${ext}`;
  const apiUrl = `https://api.github.com/repos/${STORAGE_USER}/${STORAGE_REPO}/contents/${finalName}`;
  const base64Content = buffer.toString("base64");

  await axios.put(
    apiUrl,
    {
      message: `Upload ${finalName}`,
      content: base64Content,
      branch: STORAGE_BRANCH
    },
    {
      headers: {
        "Content-Type": "application/json",
        "Authorization": `token ${token}`,
        "User-Agent": "upload-script"
      },
      timeout: 15000
    }
  );

  return {
    filename: finalName,
    size: buffer.length,
    rawUrl: `https://raw.githubusercontent.com/${STORAGE_USER}/${STORAGE_REPO}/${STORAGE_BRANCH}/${finalName}`
  };
}

// ==================================================
// FUNGSI GENERATE & UPLOAD QRIS KE GITHUB RAW
// ==================================================
async function generateAndUploadQris(nominal) {
  try {
    const dynamicQrisString = createDynamicQRIS(QRIS_STATIS, nominal);

    const qrisBase64 = await QRCode.toDataURL(dynamicQrisString, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 400
    });

    const base64Data = qrisBase64.replace(/^data:image\/\w+;base64,/, "");
    const imageBuffer = Buffer.from(base64Data, 'base64');
    const uploaded = await uploadBufferToGitHubRaw(imageBuffer, `qris_${nominal}_${Date.now()}.png`);

    return uploaded.rawUrl;
  } catch (error) {
    throw new Error(`QRIS Gen/Upload Error: ${error.message}`);
  }
}

function formatSize(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// ==================================================
// GITHUB HELPER FUNCTIONS
// ==================================================
async function getGitHubFile(filename) {
  try {
    const response = await axios.get(`${GITHUB_API}/${filename}`, {
      headers: {
        Authorization: `token ${GITHUB_TOKEN}`,
        Accept: "application/vnd.github.v3+json"
      }
    });
    return {
      content: Buffer.from(response.data.content, 'base64').toString('utf8'),
      sha: response.data.sha
    };
  } catch (err) {
    if (err.response?.status === 404) return { content: null, sha: null };
    throw err;
  }
}

async function saveToGitHub(filename, data, sha) {
  const content = Buffer.from(JSON.stringify(data, null, 2)).toString('base64');
  const payload = {
    message: `Update ${filename} - ${new Date().toISOString()}`,
    content: content,
    branch: "main"
  };
  if (sha) payload.sha = sha;

  const response = await axios.put(`${GITHUB_API}/${filename}`, payload, {
    headers: {
      Authorization: `token ${GITHUB_TOKEN}`,
      Accept: "application/vnd.github.v3+json"
    }
  });
  return response.data;
}

async function ensureRepoExists() {
  try {
    await axios.get(`https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}`, {
      headers: { Authorization: `token ${GITHUB_TOKEN}` }
    });
  } catch (err) {
    if (err.response?.status === 404) {
      await axios.post("https://api.github.com/user/repos", {
        name: GITHUB_REPO,
        private: false,
        auto_init: true
      }, {
        headers: { Authorization: `token ${GITHUB_TOKEN}` }
      });
    }
  }
}

async function getNextTrxId() {
  const counterResult = await getGitHubFile(GITHUB_COUNTER_FILE);
  let currentSeq = 100250;

  if (counterResult.content) {
    try {
      const parsed = JSON.parse(counterResult.content);
      if (parsed && typeof parsed.last_seq === 'number' && parsed.last_seq >= 100250) {
        currentSeq = parsed.last_seq + 1;
      }
    } catch (e) {}
  }

  await saveToGitHub(GITHUB_COUNTER_FILE, { last_seq: currentSeq }, counterResult.sha);
  return `GM${currentSeq}`;
}

function getWIBTime(dateObj) {
  const d = new Date(dateObj.toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');

  return {
    dateStr: `${dd}-${mm}-${yyyy}`,
    timeStr: `${hh}.${min}`
  };
}

// ==================================================
// ENDPOINT /upload (RAW GITHUB URL)
// ==================================================
app.post("/upload", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: "No file uploaded" });

    const result = await uploadBufferToGitHubRaw(req.file.buffer, req.file.originalname);

    res.json({
      success: true,
      url: result.rawUrl,
      size: formatSize(result.size)
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      success: false,
      message: err.message
    });
  }
});

// ==================================================
// ENDPOINT /v1/create
// ==================================================
app.post("/v1/create", async (req, res) => {
  try {
    const { amount, callback } = req.body;

    const totalAmount = Math.trunc(Number(amount));
    if (!totalAmount || totalAmount <= 0) {
      return res.status(400).json({ success: false, message: "Parameter amount tidak valid" });
    }

    await ensureRepoExists();

    const trxId = await getNextTrxId();

    let qrUrl;
    try {
      qrUrl = await generateAndUploadQris(totalAmount);
    } catch (e) {
      return res.status(500).json({
        success: false,
        message: "Gagal merender atau mengupload QRIS dinamis ke GitHub",
        error: e.message
      });
    }

    const now = new Date();
    const expired = new Date(now.getTime() + 5 * 60000);

    const { dateStr: tglBuat, timeStr: jamBuat } = getWIBTime(now);
    const { timeStr: jamExp } = getWIBTime(expired);

    const createdAtIsoString = now.toISOString();
    const expiryIsoString = expired.toISOString();

    const transactionData = {
      trx_id: trxId,
      gateway: "local-dynamic-qris",
      qr_content: qrUrl,
      amount: totalAmount,
      fee: 0,
      status: "pending",
      callback_url: callback || null,
      tanggal_pembuatan: tglBuat,
      generate_time: jamBuat,
      exp_time: jamExp,
      created_at: createdAtIsoString,
      expired_at: expiryIsoString
    };

    await saveToGitHub(`database/${trxId}.json`, transactionData, null);

    const pendingResult = await getGitHubFile(GITHUB_PENDING_FILE);
    let pendingList = [];
    if (pendingResult.content) {
      const parsed = JSON.parse(pendingResult.content);
      pendingList = Array.isArray(parsed) ? parsed : [];
    }

    pendingList.push({
      trx_id: trxId,
      amount: totalAmount,
      callback: callback || null,
      tanggal_pembuatan: tglBuat,
      generate_time: jamBuat,
      exp_time: jamExp
    });

    await saveToGitHub(GITHUB_PENDING_FILE, pendingList, pendingResult.sha);

    return res.status(200).json({
      status: "success",
      trx_id: trxId,
      qr_content: qrUrl,
      qr_url: qrUrl,
      payment_link: `https://goodpay-three.vercel.app/invoice/${trxId}`,
      amount: totalAmount,
      tanggal: tglBuat,
      estimasi_expired: jamExp
    });
  } catch (err) {
    console.error("Error:", err.message);
    return res.status(500).json({
      success: false,
      message: "Gagal memproses transaksi",
      error: err.message
    });
  }
});

app.listen(PORT, () => {
  console.log(`Server berjalan di http://localhost:${PORT}`);
});
