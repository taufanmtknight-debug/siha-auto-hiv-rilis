// ==UserScript==
// @name         SIHA AUTO HIV
// @namespace    siha-auto-hiv
// @version      0.1.0
// @description  v0.1.0: kerangka awal. Smartplus: tombol 🧪 SIHA membaca identitas pasien + order/hasil lab HIV lalu memasukkannya ke antrean. SIHA 2.1: panel AUTO SIHA mengisi form Tes HIV (pemeriksaan / hasil) dari antrean, TANPA menekan Simpan. Peta form SIHA belum dicocokkan dengan halaman asli.
// @author       dr. Muhamad Taufan Kurniawan
// @match        https://sihapims2.kemkes.go.id/*
// @include      /^https?:\/\/[^\/]+\/(?:[^?#]*\/)?smartplus(?:[\/?#]|$)/
// @run-at       document-idle
// @inject-into  auto
// @noframes
// @updateURL    https://raw.githubusercontent.com/taufanmtknight-debug/siha-auto-hiv-rilis/main/SIHA_AUTO_HIV.user.js
// @downloadURL  https://raw.githubusercontent.com/taufanmtknight-debug/siha-auto-hiv-rilis/main/SIHA_AUTO_HIV.user.js
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        unsafeWindow
// ==/UserScript==

/*
 * Aturan tetap (lihat CLAUDE.md):
 * - Script TIDAK PERNAH menekan Simpan/Submit di SIHA maupun Smartplus. Dokter mereview lalu klik sendiri.
 * - Tidak ada data pasien, alamat server Smartplus, atau kredensial di file ini.
 * - Data antrean hanya disimpan di penyimpanan Violentmonkey di komputer ini, terhapus otomatis setelah MASA_SIMPAN_JAM,
 *   dan tidak dikirim ke server mana pun (tidak ada GM_xmlhttpRequest / @connect).
 */

(function () {
  "use strict";

  const VERSI = "0.1.0";
  const KUNCI_ANTREAN = "siha-antrean-v1";
  const MASA_SIMPAN_JAM = 72;

  // ───────────────────────── 1. Fungsi murni (diuji di tests/) ─────────────────────────

  const rapikan = (s) => String(s == null ? "" : s).replace(/ /g, " ").replace(/[ \t]+/g, " ").trim();
  const huruf = (s) => rapikan(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  /** "14-03-1989", "14/03/1989", "1989-03-14", "14 Maret 1989" -> { d, m, y } atau null */
  function uraiTanggal(teks) {
    const t = rapikan(teks);
    let m = t.match(/\b(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})\b/);
    if (m) return cekTgl(+m[1], +m[2], +m[3]);
    m = t.match(/\b(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})\b/);
    if (m) return cekTgl(+m[3], +m[2], +m[1]);
    const BULAN = ["jan", "feb", "mar", "apr", "mei", "jun", "jul", "agu", "sep", "okt", "nov", "des"];
    const BULAN_EN = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    m = t.match(/\b(\d{1,2})\s+([A-Za-z]{3,})\.?\s+(\d{4})\b/);
    if (m) {
      const b = m[2].slice(0, 3).toLowerCase();
      let i = BULAN.indexOf(b);
      if (i < 0) i = BULAN_EN.indexOf(b);
      if (i >= 0) return cekTgl(+m[1], i + 1, +m[3]);
    }
    return null;
  }
  function cekTgl(d, m, y) {
    if (!(d >= 1 && d <= 31 && m >= 1 && m <= 12 && y >= 1900 && y <= 2100)) return null;
    return { d, m, y };
  }
  const dua = (n) => String(n).padStart(2, "0");
  /** format: "dmy" -> 14-03-1989, "ymd" -> 1989-03-14, "dmy/" -> 14/03/1989 */
  function formatTanggal(tgl, format) {
    if (!tgl) return "";
    if (format === "ymd") return `${tgl.y}-${dua(tgl.m)}-${dua(tgl.d)}`;
    if (format === "dmy/") return `${dua(tgl.d)}/${dua(tgl.m)}/${tgl.y}`;
    return `${dua(tgl.d)}-${dua(tgl.m)}-${tgl.y}`;
  }
  function tanggalHariIni(now) {
    const d = now || new Date();
    return { d: d.getDate(), m: d.getMonth() + 1, y: d.getFullYear() };
  }

  function normalJK(teks) {
    const t = huruf(teks);
    if (/^(l|lk|laki|laki laki|pria|male|m)\b/.test(t)) return "L";
    if (/^(p|pr|perempuan|wanita|female|f)\b/.test(t)) return "P";
    return "";
  }

  /** Ambil nilai setelah label "Label : nilai" dari teks halaman (satu baris). */
  function nilaiLabel(teks, reLabel) {
    const baris = String(teks || "").split(/\r?\n/);
    for (const b of baris) {
      const m = b.match(new RegExp("(?:^|\\s)(?:" + reLabel.source + ")\\s*[:：]\\s*(.+)$", "i"));
      if (m && rapikan(m[1])) return rapikan(m[1]);
    }
    return "";
  }

  /**
   * Identitas pasien dari teks halaman pasien Smartplus (innerText).
   * Peta label masih perkiraan: dicocokkan ulang saat uji live (lihat notes/peta_smartplus.md).
   */
  function uraiIdentitasSmartplus(teks) {
    const nama = nilaiLabel(teks, /nama(?:\s+pasien)?/).replace(/\s*[\/|].*$/, "");
    const nik = (nilaiLabel(teks, /nik|no\.?\s*ktp/).match(/\b\d{16}\b/) || [""])[0];
    const noRm = (nilaiLabel(teks, /no\.?\s*rm|no\.?\s*rekam\s*medis/).match(/\b\d{6,10}\b/) || [""])[0];
    const lahirTeks = nilaiLabel(teks, /tgl\.?\s*lahir(?:\s*\/\s*umur)?|tanggal\s+lahir/);
    const tglLahir = uraiTanggal(lahirTeks);
    const jk = normalJK(nilaiLabel(teks, /jenis\s+kelamin|jk|sex/));
    const alamat = nilaiLabel(teks, /alamat/);
    const hp = (nilaiLabel(teks, /no\.?\s*(?:hp|telp|telepon)|telepon|hp/).match(/\b0\d{8,13}\b/) || [""])[0];
    return { nama, nik, noRm, tglLahir, jk, alamat, hp };
  }

  const RE_HIV = /\b(?:anti[\s-]*hiv|hiv[\s-]*(?:rapid|ab|ag|1|test|tes|screening|skrining|elisa)|hiv)\b/i;

  /** Hasil HIV dari satu baris/potongan teks. "Reaktif" | "Non Reaktif" | "Indeterminate" | "" */
  function hasilHiv(teks) {
    const t = huruf(teks);
    if (/\b(non reaktif|nonreaktif|non reactive|nonreactive|negatif|negative|neg)\b/.test(t)) return "Non Reaktif";
    if (/\b(indeterminate|meragukan|inkonklusif)\b/.test(t)) return "Indeterminate";
    if (/\b(reaktif|reactive|positif|positive|pos)\b/.test(t)) return "Reaktif";
    return "";
  }

  /**
   * Cari pemeriksaan HIV di teks lab (order lab atau lembar hasil).
   * -> { ada: bool, hasil: "Reaktif"|"Non Reaktif"|"Indeterminate"|"", baris: string }
   * Kata sifilis/HBsAg di baris lain tidak ikut terbaca.
   */
  function cariTesHiv(teks) {
    const baris = String(teks || "").split(/\r?\n/).map(rapikan).filter(Boolean);
    for (let i = 0; i < baris.length; i++) {
      if (!RE_HIV.test(baris[i])) continue;
      // hasil bisa di baris yang sama atau baris berikutnya (sel tabel terpisah)
      let h = hasilHiv(baris[i].replace(RE_HIV, " "));
      if (!h && baris[i + 1] && !RE_HIV.test(baris[i + 1]) && baris[i + 1].length < 40) h = hasilHiv(baris[i + 1]);
      return { ada: true, hasil: h, baris: baris[i] };
    }
    return { ada: false, hasil: "", baris: "" };
  }

  /** Buang entri antrean yang lebih tua dari batas jam. */
  function buangKedaluwarsa(antrean, nowMs, jam) {
    const batas = (jam || MASA_SIMPAN_JAM) * 3600 * 1000;
    return (Array.isArray(antrean) ? antrean : []).filter((e) => e && nowMs - (e.waktu || 0) < batas);
  }

  /** Gabung entri baru: pasien yang sama (NIK/No.RM) diperbarui, tidak dobel. */
  function gabungAntrean(antrean, entri) {
    const sama = (a) =>
      (entri.pasien.nik && a.pasien.nik === entri.pasien.nik) || (entri.pasien.noRm && a.pasien.noRm === entri.pasien.noRm);
    const lain = antrean.filter((a) => !sama(a));
    return [entri, ...lain];
  }

  /**
   * Peta form Tes HIV SIHA 2.1 — PERKIRAAN, belum dicocokkan dengan halaman asli.
   * label = regex teks label di form; nilai = fungsi dari entri antrean.
   * Setelah peta live, isi `selector` bila kolom punya id/name yang stabil.
   */
  const PETA_FORM = {
    pemeriksaan: [
      { kunci: "nik", label: /^nik\b|nomor induk kependudukan/i, nilai: (e) => e.pasien.nik },
      { kunci: "nama", label: /^nama(\s+(lengkap|pasien|klien))?\b/i, nilai: (e) => e.pasien.nama },
      { kunci: "tglLahir", label: /tanggal\s+lahir|tgl\.?\s*lahir/i, nilai: (e) => e.pasien.tglLahir, tanggal: true },
      { kunci: "jk", label: /jenis\s+kelamin/i, nilai: (e) => (e.pasien.jk === "L" ? "Laki" : e.pasien.jk === "P" ? "Perempuan" : "") },
      { kunci: "alamat", label: /^alamat/i, nilai: (e) => e.pasien.alamat },
      { kunci: "noRm", label: /no\.?\s*(rm|rekam\s*medis)/i, nilai: (e) => e.pasien.noRm },
      { kunci: "tglTes", label: /tanggal\s+(tes|pemeriksaan|kunjungan)/i, nilai: (e) => e.tes.tglTes, tanggal: true },
    ],
    hasil: [
      { kunci: "tglHasil", label: /tanggal\s+(hasil|tes)/i, nilai: (e) => e.tes.tglHasil || e.tes.tglTes, tanggal: true },
      { kunci: "hasil1", label: /hasil\s*(tes\s*)?(r1|reagen\s*1|1)\b/i, nilai: (e) => e.tes.hasil },
      { kunci: "kesimpulan", label: /kesimpulan|hasil\s+akhir/i, nilai: (e) => e.tes.hasil },
    ],
  };

  /** Pilih teks opsi <select> terbaik untuk nilai. Cocok utuh dulu, lalu awalan, lalu mengandung. */
  function pilihOpsi(opsiTeks, nilai) {
    const n = huruf(nilai);
    if (!n) return -1;
    const daftar = opsiTeks.map(huruf);
    let i = daftar.indexOf(n);
    if (i >= 0) return i;
    i = daftar.findIndex((o) => o && o.startsWith(n));
    if (i >= 0) return i;
    // "Non Reaktif" tidak boleh cocok ke "Reaktif" dan sebaliknya
    return daftar.findIndex((o) => o && (o.split(" ").includes(n) || (n.length > 3 && o.includes(n))) && !(n === "reaktif" && /non/.test(o)));
  }

  // ───────────────────────── 2. Penyimpanan antrean ─────────────────────────

  const adaGM = typeof GM_getValue === "function";
  function bacaAntrean() {
    let a = [];
    try { a = adaGM ? GM_getValue(KUNCI_ANTREAN, []) : []; } catch (_) {}
    return buangKedaluwarsa(a, Date.now());
  }
  function simpanAntrean(a) {
    try { if (adaGM) GM_setValue(KUNCI_ANTREAN, buangKedaluwarsa(a, Date.now())); } catch (_) {}
  }

  // ───────────────────────── 3. UI umum ─────────────────────────

  const CSS = `
  #siha-auto-btn{position:fixed;right:16px;bottom:150px;z-index:2147483000;background:#b91c1c;color:#fff;border:0;border-radius:24px;
    padding:10px 14px;font:600 14px system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer}
  #siha-auto-panel{position:fixed;right:16px;bottom:200px;z-index:2147483000;width:min(380px,calc(100vw - 32px));max-height:70vh;overflow:auto;
    background:#fff;color:#111;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.3);font:13px/1.4 system-ui,sans-serif;padding:12px}
  #siha-auto-panel h3{margin:0 0 8px;font-size:15px}
  #siha-auto-panel .sa-item{border:1px solid #e5e7eb;border-radius:8px;padding:8px;margin:6px 0}
  #siha-auto-panel button{margin:4px 4px 0 0;padding:6px 10px;border-radius:6px;border:1px solid #d1d5db;background:#f9fafb;cursor:pointer;font:inherit}
  #siha-auto-panel button.sa-utama{background:#b91c1c;color:#fff;border-color:#b91c1c}
  #siha-auto-panel .sa-kecil{color:#6b7280;font-size:12px}
  .siha-auto-terisi{outline:2px solid #f59e0b !important;background:#fffbeb !important}
  `;
  function pasangCSS() {
    if (document.getElementById("siha-auto-css")) return;
    const s = document.createElement("style");
    s.id = "siha-auto-css";
    s.textContent = CSS;
    document.head.appendChild(s);
  }
  function el(tag, attr, ...anak) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attr || {})) {
      if (k === "onclick") e.addEventListener("click", v);
      else if (k === "class") e.className = v;
      else e.setAttribute(k, v);
    }
    for (const a of anak) if (a != null) e.append(a.nodeType ? a : document.createTextNode(String(a)));
    return e;
  }
  function tombolUtama(label, onClick) {
    pasangCSS();
    if (document.getElementById("siha-auto-btn")) return;
    document.body.appendChild(el("button", { id: "siha-auto-btn", onclick: onClick }, label));
  }
  function bukaPanel(isi) {
    pasangCSS();
    let p = document.getElementById("siha-auto-panel");
    if (p) p.remove();
    p = el("div", { id: "siha-auto-panel" });
    p.append(...isi);
    document.body.appendChild(p);
    return p;
  }
  function tutupPanel() {
    const p = document.getElementById("siha-auto-panel");
    if (p) p.remove();
  }

  // ───────────────────────── 4. Sisi Smartplus: ambil data pasien ─────────────────────────

  function halamanSmartplus() {
    return /\/smartplus(\/|$)/i.test(location.pathname) || /^\s*smart\s*plus\b/i.test(document.title || "");
  }
  function baseSmartplus() {
    const m = location.pathname.match(/^(.*?\/smartplus\/)/i);
    return location.origin + (m ? m[1] : "/smartplus/");
  }
  function noregDariUrl() {
    const m = location.pathname.match(/pasien_detail\/([^\/]+)\/([^\/]+)/i);
    return m ? { noreg: decodeURIComponent(m[1]), norm: decodeURIComponent(m[2]) } : null;
  }
  async function ambilTeks(url) {
    const r = await fetch(url, { credentials: "include" });
    if (r.redirected && /auth\/login/i.test(r.url)) throw new Error("Sesi Smartplus habis, silakan login ulang.");
    const html = await r.text();
    const d = new DOMParser().parseFromString(html, "text/html");
    d.querySelectorAll("script,style").forEach((x) => x.remove());
    // sel tabel dipisah baris supaya cariTesHiv bisa membaca "nama tes" lalu "hasil"
    d.querySelectorAll("td,th,br,p,div,li,tr").forEach((x) => x.append("\n"));
    return { html, teks: d.body ? d.body.textContent : "" };
  }

  async function bacaLabHivSmartplus(noreg) {
    const base = baseSmartplus();
    const hasil = { order: { ada: false }, hasil: { ada: false }, tglHasil: null };
    try {
      const o = await ambilTeks(`${base}lab/splab/lab_modal_lad/${encodeURIComponent(noreg)}`);
      hasil.order = cariTesHiv(o.teks);
    } catch (e) { hasil.galatOrder = e.message; }
    try {
      const r = await ambilTeks(`${base}hasil_lab/riwayat_hasil_lab/${encodeURIComponent(noreg)}`);
      const ids = [...r.html.matchAll(/load_hasil_lab_detail\(\s*'([^']+)'\s*,\s*'([^']+)'/g)].map((m) => m[1]);
      for (const id of [...new Set(ids)].slice(0, 6)) {
        const l = await ambilTeks(`${base}hasil_lab/hasil_lab/print_hasil_labx_by_id_sample/${encodeURIComponent(id)}/${encodeURIComponent(noreg)}`);
        const t = cariTesHiv(l.teks);
        if (t.ada) {
          hasil.hasil = t;
          hasil.tglHasil = uraiTanggal(nilaiLabel(l.teks, /tgl\.?\s*(hasil|periksa|sampling)|tanggal/));
          break;
        }
      }
    } catch (e) { hasil.galatHasil = e.message; }
    return hasil;
  }

  async function smartplusKeAntrean() {
    const reg = noregDariUrl();
    if (!reg) {
      bukaPanel([el("h3", {}, "🧪 SIHA"), el("div", {}, "Buka halaman pasien (E-IGD → detail pasien) dulu, lalu tekan tombol ini lagi.")]);
      return;
    }
    bukaPanel([el("h3", {}, "🧪 SIHA"), el("div", {}, "Membaca identitas & lab HIV…")]);
    const pasien = uraiIdentitasSmartplus(document.body.innerText || "");
    if (!pasien.noRm) pasien.noRm = reg.norm;
    const lab = await bacaLabHivSmartplus(reg.noreg);
    const entri = {
      id: reg.noreg,
      waktu: Date.now(),
      pasien,
      tes: {
        tglTes: tanggalHariIni(),
        tglHasil: lab.tglHasil,
        hasil: lab.hasil.ada ? lab.hasil.hasil : "",
        sumberOrder: lab.order.ada ? lab.order.baris : "",
        sumberHasil: lab.hasil.ada ? lab.hasil.baris : "",
      },
    };
    const kurang = [];
    if (!pasien.nama) kurang.push("nama");
    if (!pasien.nik) kurang.push("NIK");
    if (!pasien.tglLahir) kurang.push("tgl lahir");
    if (!pasien.jk) kurang.push("jenis kelamin");
    simpanAntrean(gabungAntrean(bacaAntrean(), entri));
    bukaPanel([
      el("h3", {}, "🧪 Masuk antrean SIHA"),
      el("div", {}, `${pasien.nama || "(nama tidak terbaca)"} · ${pasien.jk || "?"} · lahir ${formatTanggal(pasien.tglLahir) || "?"}`),
      el("div", {}, `Order HIV: ${lab.order.ada ? "ada" : "tidak ditemukan"}${lab.galatOrder ? " (" + lab.galatOrder + ")" : ""}`),
      el("div", {}, `Hasil HIV: ${entri.tes.hasil || (lab.hasil.ada ? "belum terbaca" : "belum keluar")}${lab.galatHasil ? " (" + lab.galatHasil + ")" : ""}`),
      kurang.length ? el("div", { class: "sa-kecil" }, "Tidak terbaca: " + kurang.join(", ") + " — isi manual di SIHA.") : null,
      el("div", { class: "sa-kecil" }, "Sekarang buka SIHA → form Tes HIV → tombol AUTO SIHA."),
      el("button", { onclick: tutupPanel }, "Tutup"),
    ]);
  }

  // ───────────────────────── 5. Sisi SIHA: isi form ─────────────────────────

  function halamanSiha() {
    return /(^|\.)sihapims2\.kemkes\.go\.id$/i.test(location.hostname);
  }
  function terlihat(e) {
    return !!(e && (e.offsetParent || e.getClientRects().length));
  }
  /** Cari kontrol (input/select/textarea) berdasarkan teks label di dekatnya. */
  function cariKontrol(reLabel) {
    const calon = [...document.querySelectorAll("label, th, td, dt, span, div, p")].filter((x) => {
      if (!terlihat(x)) return false;
      const t = rapikan(x.textContent).replace(/[*:]+\s*$/, "").trim();
      return t.length > 0 && t.length < 60 && reLabel.test(t);
    });
    for (const lb of calon) {
      if (lb.htmlFor) {
        const k = document.getElementById(lb.htmlFor);
        if (k && terlihat(k)) return k;
      }
      const dalam = lb.querySelector("input:not([type=hidden]),select,textarea");
      if (dalam && terlihat(dalam)) return dalam;
      let n = lb;
      for (let naik = 0; naik < 3 && n; naik++, n = n.parentElement) {
        let s = n.nextElementSibling;
        for (let j = 0; j < 3 && s; j++, s = s.nextElementSibling) {
          const k = s.matches("input,select,textarea") ? s : s.querySelector("input:not([type=hidden]),select,textarea");
          if (k && terlihat(k)) return k;
        }
      }
    }
    return null;
  }
  function picu(k) {
    for (const ev of ["input", "change", "blur"]) k.dispatchEvent(new Event(ev, { bubbles: true }));
    try {
      const $ = (typeof unsafeWindow !== "undefined" ? unsafeWindow : window).jQuery;
      if ($) $(k).trigger("change"); // select2 / plugin jQuery
    } catch (_) {}
  }
  function aturNilai(k, nilai, isTanggal) {
    if (k.tagName === "SELECT") {
      const i = pilihOpsi([...k.options].map((o) => o.textContent), nilai);
      if (i < 0) return false;
      k.selectedIndex = i;
    } else if (isTanggal) {
      k.value = formatTanggal(nilai, k.type === "date" ? "ymd" : "dmy");
    } else {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(k), "value");
      if (setter && setter.set) setter.set.call(k, nilai); else k.value = nilai;
    }
    picu(k);
    k.classList.add("siha-auto-terisi");
    return true;
  }
  /** Isi form sesuai tahap. Tidak menimpa kolom yang sudah berisi. Tidak pernah klik Simpan. */
  function isiForm(entri, tahap) {
    const laporan = [];
    for (const f of PETA_FORM[tahap]) {
      const v = f.nilai(entri);
      if (!v) { laporan.push(`– ${f.kunci}: data kosong`); continue; }
      const k = f.selector ? document.querySelector(f.selector) : cariKontrol(f.label);
      if (!k) { laporan.push(`✗ ${f.kunci}: kolom tidak ditemukan`); continue; }
      if (k.tagName !== "SELECT" && rapikan(k.value)) { laporan.push(`• ${f.kunci}: sudah berisi, dibiarkan`); continue; }
      laporan.push(aturNilai(k, v, f.tanggal) ? `✓ ${f.kunci}` : `✗ ${f.kunci}: pilihan tidak cocok`);
    }
    return laporan;
  }

  function panelSiha() {
    const a = bacaAntrean();
    const isi = [el("h3", {}, `AUTO SIHA v${VERSI}`)];
    if (!a.length) isi.push(el("div", {}, "Antrean kosong. Di Smartplus, buka pasien yang dicek HIV lalu tekan 🧪 SIHA."));
    for (const e of a) {
      const p = e.pasien;
      isi.push(
        el("div", { class: "sa-item" },
          el("b", {}, p.nama || "(tanpa nama)"),
          el("div", { class: "sa-kecil" }, `${p.jk || "?"} · lahir ${formatTanggal(p.tglLahir) || "?"} · NIK ${p.nik ? p.nik.slice(0, 4) + "…" + p.nik.slice(-4) : "?"}`),
          el("div", { class: "sa-kecil" }, `Hasil HIV: ${e.tes.hasil || "belum ada"}`),
          el("button", { class: "sa-utama", onclick: () => tampilLaporan(e, "pemeriksaan") }, "Isi pemeriksaan"),
          el("button", { onclick: () => tampilLaporan(e, "hasil"), ...(e.tes.hasil ? {} : { disabled: "" }) }, "Isi hasil lab"),
          el("button", { onclick: () => { simpanAntrean(bacaAntrean().filter((x) => x.id !== e.id)); panelSiha(); } }, "Selesai/hapus")
        )
      );
    }
    isi.push(el("div", { class: "sa-kecil" }, `Script tidak menekan Simpan. Antrean terhapus otomatis setelah ${MASA_SIMPAN_JAM} jam.`));
    if (a.length) isi.push(el("button", { onclick: () => { simpanAntrean([]); panelSiha(); } }, "Kosongkan antrean"));
    isi.push(el("button", { onclick: tutupPanel }, "Tutup"));
    bukaPanel(isi);
  }
  function tampilLaporan(entri, tahap) {
    const lap = isiForm(entri, tahap);
    bukaPanel([
      el("h3", {}, tahap === "pemeriksaan" ? "Hasil isi pemeriksaan" : "Hasil isi hasil lab"),
      ...lap.map((l) => el("div", {}, l)),
      el("div", { class: "sa-kecil" }, "Kolom kuning = diisi script. Periksa, lengkapi sisanya, lalu klik Simpan sendiri."),
      el("button", { onclick: panelSiha }, "Kembali"),
      el("button", { onclick: tutupPanel }, "Tutup"),
    ]);
  }

  // ───────────────────────── 6. Boot ─────────────────────────

  const UJI = typeof globalThis !== "undefined" && globalThis.__SIHA_AUTO_TEST__;
  if (UJI) {
    globalThis.__SIHA_AUTO_TEST__.api = {
      uraiTanggal, formatTanggal, normalJK, nilaiLabel, uraiIdentitasSmartplus, hasilHiv, cariTesHiv,
      buangKedaluwarsa, gabungAntrean, pilihOpsi, PETA_FORM,
    };
    return;
  }
  if (document.documentElement.hasAttribute("data-siha-auto")) return;
  document.documentElement.setAttribute("data-siha-auto", VERSI);

  if (halamanSiha()) {
    tombolUtama("AUTO SIHA", panelSiha);
    if (typeof GM_addValueChangeListener === "function") {
      GM_addValueChangeListener(KUNCI_ANTREAN, (_k, _lama, _baru, jauh) => {
        if (jauh && document.getElementById("siha-auto-panel")) panelSiha();
      });
    }
  } else if (halamanSmartplus() && !/auth\/login/i.test(location.pathname)) {
    tombolUtama("🧪 SIHA", () => smartplusKeAntrean().catch((e) => bukaPanel([el("h3", {}, "🧪 SIHA"), el("div", {}, "Gagal: " + e.message), el("button", { onclick: tutupPanel }, "Tutup")])));
  }
})();
