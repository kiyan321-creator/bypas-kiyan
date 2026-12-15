// Terhubung langsung ke backend Vercel Serverless Function (/api/resolve)
const API_ENDPOINT = "/api/resolve";

// Daftar domain yang saat ini aktif didukung
const SUPPORTED_DOMAINS = ["move2link.co"];
const HISTORY_KEY = "bypas_kiyan_history";

// Ambil elemen HTML
const form = document.getElementById("resolver-form");
const urlInput = document.getElementById("shortlink-input");
const submitBtn = document.getElementById("submit-btn");
const statusBox = document.getElementById("status-box");
const statusText = document.getElementById("status-text");
const errorBox = document.getElementById("error-box");
const resultBox = document.getElementById("result-box");
const resultUrlEl = document.getElementById("result-url");
const copyBtn = document.getElementById("copy-btn");
const openBtn = document.getElementById("open-btn");
const clearHistoryBtn = document.getElementById("clear-history-btn");
const emptyHistoryEl = document.getElementById("empty-history");
const historyListEl = document.getElementById("history-list");

// Muat riwayat saat halaman dibuka
document.addEventListener("DOMContentLoaded", renderHistory);

// Saat tombol PROSES LINK ditekan
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  resetMessages();

  const rawUrl = urlInput.value.trim();
  const validation = validateShortlink(rawUrl);

  if (!validation.valid) {
    showError(validation.message);
    return;
  }

  setLoading(true, `Memeriksa ${validation.hostname}...`);

  try {
    const response = await fetch(API_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: validation.cleanUrl }),
    });

    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) {
      throw new Error(
        "Server API (/api/resolve) belum aktif di pratinjau lokal SPCK. Setelah ini kita online-kan ke Vercel agar langsung berfungsi."
      );
    }

    const data = await response.json();

    if (!response.ok || !data.success || !data.destination) {
      throw new Error(data.error || "Gagal menemukan URL tujuan.");
    }

    showResult(data.destination);
    saveToHistory(validation.cleanUrl, data.destination);
  } catch (err) {
    showError(err.message || "Terjadi kesalahan saat memproses link.");
  } finally {
    setLoading(false);
  }
});

// Validasi format URL & domain yang didukung
function validateShortlink(input) {
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return { valid: false, message: "Format URL tidak valid. Pastikan diawali https://" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { valid: false, message: "Hanya protokol http atau https yang diizinkan." };
  }

  const hostname = parsed.hostname.replace(/^www\./, "").toLowerCase();
  const isSupported = SUPPORTED_DOMAINS.some(
    (domain) => hostname === domain || hostname.endsWith("." + domain)
  );

  if (!isSupported) {
    return {
      valid: false,
      message: `Domain "${hostname}" belum didukung. Saat ini baru aktif: ${SUPPORTED_DOMAINS.join(", ")}.`,
    };
  }

  return { valid: true, cleanUrl: parsed.href, hostname };
}

// Atur status loading
function setLoading(isLoading, message = "Memeriksa link...") {
  submitBtn.disabled = isLoading;
  submitBtn.textContent = isLoading ? "MEMPROSES..." : "PROSES LINK";
  statusText.textContent = message;
  statusBox.classList.toggle("hidden", !isLoading);
}

// Sembunyikan pesan lama
function resetMessages() {
  errorBox.classList.add("hidden");
  errorBox.textContent = "";
  resultBox.classList.add("hidden");
}

// Tampilkan pesan error
function showError(message) {
  errorBox.textContent = message;
  errorBox.classList.remove("hidden");
}

// Tampilkan hasil URL tujuan
function showResult(destinationUrl) {
  resultUrlEl.textContent = destinationUrl;
  openBtn.href = destinationUrl;
  resultBox.classList.remove("hidden");
}

// Tombol COPY LINK
copyBtn.addEventListener("click", async () => {
  const text = resultUrlEl.textContent;
  if (!text) return;

  try {
    await navigator.clipboard.writeText(text);
    copyBtn.textContent = "TERSALIN!";
  } catch {
    const tempInput = document.createElement("textarea");
    tempInput.value = text;
    document.body.appendChild(tempInput);
    tempInput.select();
    document.execCommand("copy");
    document.body.removeChild(tempInput);
    copyBtn.textContent = "TERSALIN!";
  }

  setTimeout(() => {
    copyBtn.textContent = "COPY LINK";
  }, 1800);
});

// Simpan ke riwayat browser (localStorage)
function saveToHistory(source, destination) {
  const history = getHistory();
  const updated = [{ source, destination, time: Date.now() }, ...history].slice(0, 10);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
  renderHistory();
}

function getHistory() {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY)) || [];
  } catch {
    return [];
  }
}

function renderHistory() {
  const history = getHistory();

  if (history.length === 0) {
    emptyHistoryEl.classList.remove("hidden");
    historyListEl.classList.add("hidden");
    clearHistoryBtn.classList.add("hidden");
    historyListEl.innerHTML = "";
    return;
  }

  emptyHistoryEl.classList.remove("hidden");
  emptyHistoryEl.classList.add("hidden");
  historyListEl.classList.remove("hidden");
  clearHistoryBtn.classList.remove("hidden");

  historyListEl.innerHTML = history
    .map(
      (item) => `
      <div class="history-item">
        <span class="history-source">${escapeHtml(item.source)}</span>
        <a href="${escapeHtml(item.destination)}" target="_blank" rel="noopener noreferrer" class="history-dest">
          ${escapeHtml(item.destination)}
        </a>
      </div>
    `
    )
    .join("");
}

clearHistoryBtn.addEventListener("click", () => {
  localStorage.removeItem(HISTORY_KEY);
  renderHistory();
});

// Cegah XSS pada teks riwayat
function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

