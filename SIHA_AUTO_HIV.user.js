// ==UserScript==
// @name         SIHA AUTO HIV
// @namespace    siha-auto-hiv
// @version      0.4.0
// @description  v0.4.0: jalur cepat untuk Claude — 1 perintah (event siha-auto-perintah) mengecek identitas, mengisi seluruh form, lalu mengembalikan nilai kolom. Tidak pernah menekan Simpan.
// @author       dr. Muhamad Taufan Kurniawan
// @match        https://sihapims2.kemkes.go.id/*
// @run-at       document-idle
// @inject-into  auto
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

  const VERSI = "0.4.0";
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

  /** Smartplus sering menaruh label dan ": nilai" di baris terpisah. Gabungkan jadi "Label : nilai". */
  function gabungTitikDua(teks) {
    return String(teks || "").replace(/\s*\n\s*([:：])/g, " $1");
  }

  /**
   * Identitas pasien dari teks halaman pasien Smartplus (innerText).
   * Dipetakan live 28 Nov 2026 (E-Poliklinik): No. RM, Nama Pasien, NIK, TTL / Umur, Jenis Kelamin, Alamat.
   */
  function uraiIdentitasSmartplus(teks) {
    teks = gabungTitikDua(teks);
    const nama = nilaiLabel(teks, /nama(?:\s+pasien)?/).replace(/\s*[\/|].*$/, "").replace(/,\s*(tn|ny|nn|an|by|sdr|sdri)\.?$/i, "");
    const nik = (nilaiLabel(teks, /nik|no\.?\s*ktp/).match(/\b\d{16}\b/) || teks.match(/\bNIK\s*[:：]?\s*(\d{16})\b/i) || ["", ""]).slice(-1)[0];
    const noRm = (nilaiLabel(teks, /no\.?\s*rm|no\.?\s*rekam\s*medis/).match(/\b\d{6,10}\b/) || [""])[0];
    const lahirTeks = nilaiLabel(teks, /ttl(?:\s*\/\s*umur)?|tgl\.?\s*lahir(?:\s*\/\s*umur)?|tanggal\s+lahir/);
    const tglLahir = uraiTanggal(lahirTeks);
    const jk = normalJK(nilaiLabel(teks, /jenis\s+kelamin|jk|sex/));
    const alamat = nilaiLabel(teks, /alamat/);
    const hp = (nilaiLabel(teks, /no\.?\s*(?:hp|telp|telepon)|telepon|hp/).match(/\b0\d{8,13}\b/) || [""])[0];
    return { nama, nik, noRm, tglLahir, jk, alamat, hp };
  }

  /**
   * Teks halaman Smartplus termasuk kotak identitas yang sedang terlipat (display:none tidak masuk innerText).
   * Kotak dibuka sementara lewat style saja (tanpa klik), lalu dikembalikan.
   */
  function teksHalamanLengkap(doc) {
    doc = doc || document;
    const win = doc.defaultView || window;
    const dibuka = [];
    doc.querySelectorAll("div,table,tbody,tr,section,ul").forEach((e) => {
      if (/\bNIK\b|No\.?\s*RM|Jenis\s+Kelamin/i.test(e.textContent || "") && win.getComputedStyle(e).display === "none") {
        dibuka.push([e, e.style.getPropertyValue("display"), e.style.getPropertyPriority("display")]);
        e.style.setProperty("display", "block", "important");
      }
    });
    const teks = doc.body ? doc.body.innerText || "" : "";
    dibuka.forEach(([e, v, pr]) => (v ? e.style.setProperty("display", v, pr) : e.style.removeProperty("display")));
    return teks;
  }

  /** Bagian Assessment (A) dari lembar CPPT/SOAP Smartplus: antara "▶ A..." dan "▶ P...". */
  function ambilAsesmen(teks) {
    const baris = String(teks || "").split(/\r?\n/).map(rapikan);
    let ambil = false;
    const out = [];
    for (const b of baris) {
      if (/^[▶►>]?\s*A\b/.test(b) && /^[▶►]|^A\s*(\(|:|$)|assess?ment/i.test(b)) { ambil = true; continue; }
      if (ambil && /^[▶►]?\s*P\b/.test(b) && /^[▶►]|^P\s*(\(|:|$)|plan/i.test(b)) break;
      if (ambil && b) out.push(b);
    }
    return out.join("\n");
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

  // ── Peta form SIHA 2.1 (dipetakan live 28 Nov 2026, lihat notes/peta_siha.md) ──
  // SIHA memakai Kendo UI: dropdown = kendoComboBox (diisi dengan id pilihan), tanggal = kendoDatePicker.
  // Tiap form terbuka di iframe; script berjalan di dalam iframe itu.

  /** Penyakit terkait pasien (checkbox penyakit_id_N di Kajian Tingkat Risiko). */
  const PENYAKIT = [
    [1, /\b(tb|tbc|tb paru|tuberkulosis|tuberculosis|koch|oat)\b/],
    [2, /\bdermatitis\b/],
    [3, /\bherpes\b/],
    [4, /\b(sifilis|syphilis|lues)\b/],
    [5, /\bhepatitis\b/],
    [6, /\b(diare|diarrhea|diarrhoea|gea|gastroenteritis)\b/],
    [7, /\b(lgv|limfogranuloma|lymphogranuloma)\b/],
    [8, /\btoksoplasm|\btoxoplasm/],
    [9, /\b(kandidiasis|candidiasis|kandida|candida|oral thrush)\b/],
    [10, /\b(pcp|pneumocystis)\b/],
    [11, /\bwasting\b/],
  ];
  const PENYAKIT_NAMA = { 1: "TB", 2: "Dermatitis", 3: "Herpes", 4: "Sifilis", 5: "Hepatitis", 6: "Diare", 7: "LGV",
    8: "Toksoplasmosis", 9: "Kandidiasis", 10: "PCP", 11: "Wasting syndrome" };
  /** Id penyakit dari teks diagnosis/keluhan Smartplus. */
  function deteksiPenyakit(teks) {
    const t = " " + huruf(teks) + " ";
    return PENYAKIT.filter(([, re]) => re.test(t)).map(([id]) => id);
  }
  function deteksiHamil(teks, jk) {
    if (jk && jk !== "P") return false;
    return /\b(hamil|gravida|kehamilan|g\d+p\d+a?\d*|inpartu|parturien)\b/i.test(huruf(teks));
  }
  /** Kelompok populasi (checkbox kelompok_populasi_id_N). 8 TB, 9 IMS, 5 Hepatitis, 12 Populasi Umum. */
  function kelompokPopulasi(penyakit) {
    const k = [];
    if (penyakit.includes(1)) k.push(8);
    if (penyakit.some((x) => [3, 4, 7].includes(x))) k.push(9);
    if (penyakit.includes(5)) k.push(5);
    return k.length ? k : [12];
  }

  /**
   * Rencana isian tiap form. Hasil: { combo: {id: nilai}, tanggal: {id: {d,m,y}}, teks: {id: nilai},
   * cek: [id...], cekKelompok: [id...], catatan: [teks...] }. Id berakhiran "*" = awalan (id dinamis).
   */
  function rencanaKajian(e) {
    const k = e.klinis || {};
    const penyakit = Array.isArray(k.penyakit) ? k.penyakit : [];
    const r = {
      combo: { kajian_1_id: 0, kajian_2_id: 0, kajian_3_id: 0, kajian_4_id: 0, kajian_5_id: 0, kajian_99_id: 0,
        sedia_test_id: 1, risiko_id: 0, penyakit_lain_id: penyakit.length ? 1 : 0 },
      cek: penyakit.map((id) => `penyakit_id_${id}`),
      cekKelompok: kelompokPopulasi(penyakit).map((id) => `kelompok_populasi_id_${id}`),
      catatan: ["Isi sendiri dari anamnesis: frekuensi hubungan seksual & pemakaian kondom (bila relevan)."],
    };
    if (k.hamil) r.catatan.push("Pasien tampak hamil: pilih Usia Kehamilan.");
    return r;
  }
  function rencanaPermohonan(e) {
    const t = e.tes || {};
    return {
      tanggal: { dt_tgl_permohonan: t.tglOrder || t.tglTes },
      // add_hiv: ComboBox alasan_pemeriksaan_id & jenis_test_id. add_hiv_ims (dari tab kunjungan): alasan_pemeriksaan_id_1
      // (ComboBox) & jenis_test_id_1 (centang "Pemeriksaan Serologis").
      combo: { "alasan_pemeriksaan_id|alasan_pemeriksaan_id_1": 1 }, // Rekomendasi Dokter
      comboAtauCek: { "jenis_test_id|jenis_test_id_1": 1 }, // Pemeriksaan Serologis
      cekLabel: [/^(tes |pemeriksaan )?hiv$/i],
      catatan: ["Laboratorium dibiarkan sesuai bawaan SIHA (RS sendiri)."],
    };
  }
  function rencanaDiagnosis(e) {
    const t = e.tes || {};
    if (t.hasil === "Non Reaktif") {
      return {
        // Negatif HIV, Bukan ODHIV. PrEP: aturan dokter 28 Nov 2026 -> semua "Tidak" (0) untuk pasien bukan kelompok berisiko.
        combo: { "hasil_akhir_id_*": 1, status_hiv_id: 1, prep_ditawarkan_id: 0, iha_1_id: 0, iha_2_id: 0, prep_eligible_id: 0, prep_setuju_id: 0 },
        tanggal: { "dt_tgl_terima_*": t.tglHasil || t.tglTes },
        catatan: ["PrEP diisi \"Tidak\" (aturan dokter). Bila pasien kelompok berisiko (LSL, waria, PS, penasun, pasangan ODHIV), ubah sendiri."],
      };
    }
    if (t.hasil === "Reaktif") {
      return { catatan: ["Hasil REAKTIF: tentukan Hasil Akhir & Status ODHIV sendiri sesuai R1–R3. Script tidak mengisi."] };
    }
    return { catatan: ["Hasil HIV belum ada di antrean. Tekan 🧪 SIHA lagi di Smartplus setelah hasil keluar."] };
  }
  function rencanaKunjungan(e) {
    return {
      tanggal: { dt_tgl_kunjungan: (e.tes || {}).tglTes },
      combo: { kelompok_alasan_id: 1, jenis_layanan_test_id: 1 }, // Tes, Layanan Statis
      cekTunda: ["alasan_id_1_1"], // Tes HIV (muncul setelah kelompok alasan = Tes)
    };
  }
  function rencanaCariNik(e) {
    return { combo: { warga_negara_id: 1 }, teks: { nik: (e.pasien || {}).nik } };
  }

  /** Form SIHA yang dikenali, berdasarkan path iframe. */
  const FORM_SIHA = [
    { re: /\/pasienkunjungan\/edit_periksa_hiv/i, nama: "Kajian Tingkat Risiko", rencana: rencanaKajian },
    { re: /\/permohonanlab\/(add|edit)_hiv(_ims)?\b/i, nama: "Permohonan Lab Tes HIV", rencana: rencanaPermohonan },
    { re: /\/pasienkunjungan\/edit_diagnosis_hiv/i, nama: "Diagnosis HIV", rencana: rencanaDiagnosis },
    { re: /\/pasienkunjungan\/add_init/i, nama: "Cari pasien (Tambah Kunjungan)", rencana: rencanaCariNik },
    { re: /\/pasienkunjungan\/add\b/i, nama: "Kunjungan baru", rencana: rencanaKunjungan },
  ];
  function formUntukPath(path) {
    return FORM_SIHA.find((f) => f.re.test(path)) || null;
  }
  /** Cocokkan entri antrean dengan NIK / No.RM yang tampil di halaman SIHA. */
  function cocokkanEntri(antrean, teksHalaman) {
    const t = String(teksHalaman || "");
    return (antrean || []).find((e) => (e.pasien.nik && t.includes(e.pasien.nik)) || (e.pasien.noRm && new RegExp("\\b" + e.pasien.noRm + "\\b").test(t))) || null;
  }

  /** v0.4.0 jalur cepat Claude: tanggal boleh {d,m,y} atau teks "dd/mm/yyyy". */
  function tglDariInput(x) {
    if (!x) return null;
    if (typeof x === "object" && x.y) return cekTgl(+x.d, +x.m, +x.y);
    return uraiTanggal(String(x));
  }
  /** Rapikan data yang dikirim Claude menjadi bentuk entri antrean. */
  function normalkanData(d) {
    d = d || {};
    const p = d.pasien || {}, t = d.tes || {}, k = d.klinis || {};
    return {
      pasien: { ...p, nik: p.nik ? String(p.nik).replace(/\D/g, "") : "", noRm: p.noRm ? rapikan(p.noRm) : "", tglLahir: tglDariInput(p.tglLahir) },
      tes: { ...t, tglTes: tglDariInput(t.tglTes), tglOrder: tglDariInput(t.tglOrder), tglHasil: tglDariInput(t.tglHasil) },
      klinis: { penyakit: Array.isArray(k.penyakit) ? k.penyakit : [], hamil: !!k.hamil },
    };
  }
  /** Aturan SOP: cocok = NIK sama DAN (No.RM sama ATAU tanggal lahir sama). */
  function cekIdentitasTeks(teks, pasien) {
    const t = String(teks || "");
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const p = pasien || {};
    const nik = !!p.nik && new RegExp("(^|\\D)" + esc(p.nik) + "(\\D|$)").test(t);
    const rm = !!p.noRm && new RegExp("(^|[^\\w])" + esc(p.noRm) + "([^\\w]|$)").test(t);
    const tgl = !!p.tglLahir && ["dmy", "dmy/", "ymd"].some((f) => t.includes(formatTanggal(p.tglLahir, f)));
    return { cocok: nik && (rm || tgl), nik, rm, tglLahir: tgl };
  }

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
    const m = location.pathname.match(/pasien_(?:detail|list)\/([^\/]+)\/([^\/]+)/i);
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
    return { html, teks: gabungTitikDua(d.body ? d.body.textContent : "") };
  }

  async function bacaLabHivSmartplus(noreg) {
    const base = baseSmartplus();
    const hasil = { order: { ada: false }, hasil: { ada: false }, tglHasil: null, tglOrder: null };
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
          hasil.tglHasil = uraiTanggal(nilaiLabel(l.teks, /tgl\.?\s*hasil/));
          hasil.tglOrder = uraiTanggal(nilaiLabel(l.teks, /tgl\.?\s*terima/));
          break;
        }
      }
    } catch (e) { hasil.galatHasil = e.message; }
    return hasil;
  }

  /** Diagnosis (Assessment) kunjungan ini dari CPPT Smartplus → penyakit & kehamilan untuk Kajian Risiko. */
  async function bacaKlinisSmartplus(noreg, jk) {
    const klinis = { penyakit: [], hamil: false, sumber: "" };
    const modul = (location.pathname.match(/\/soap\/([^\/]+)\//i) || [])[1];
    let teksA = "";
    // baris riwayat SOAP di halaman: get_cppt_new('<id>'); pilih yang No.Reg-nya sama, kalau tidak ada ambil yang pertama
    const baris = [...document.querySelectorAll("tr")].filter((tr) => /get_cppt_new\(/.test(tr.innerHTML));
    const pilih = baris.find((tr) => tr.textContent.includes(noreg)) || baris[0];
    const id = pilih && (pilih.innerHTML.match(/get_cppt_new\(\s*'([^']+)'/) || [])[1];
    if (id && modul) {
      try {
        const r = await ambilTeks(`${baseSmartplus()}soap/${modul}/get_view_cppt/${encodeURIComponent(id)}`);
        teksA = ambilAsesmen(r.teks);
        klinis.sumber = "CPPT";
      } catch (_) {}
    }
    if (!teksA) {
      teksA = ambilAsesmen(document.body.innerText || "");
      if (teksA) klinis.sumber = "halaman";
    }
    klinis.penyakit = deteksiPenyakit(teksA);
    klinis.hamil = deteksiHamil(teksA, jk);
    return klinis;
  }

  async function smartplusKeAntrean() {
    const reg = noregDariUrl();
    if (!reg) {
      bukaPanel([el("h3", {}, "🧪 SIHA"), el("div", {}, "Buka halaman pasien (E-IGD / E-Poliklinik → detail pasien) dulu, lalu tekan tombol ini lagi.")]);
      return;
    }
    bukaPanel([el("h3", {}, "🧪 SIHA"), el("div", {}, "Membaca identitas & lab HIV…")]);
    const pasien = uraiIdentitasSmartplus(teksHalamanLengkap(document));
    if (!pasien.noRm) pasien.noRm = reg.norm;
    const lab = await bacaLabHivSmartplus(reg.noreg);
    const klinis = await bacaKlinisSmartplus(reg.noreg, pasien.jk);
    const entri = {
      id: reg.noreg,
      waktu: Date.now(),
      pasien,
      klinis,
      tes: {
        tglTes: tanggalHariIni(),
        tglHasil: lab.tglHasil,
        tglOrder: lab.tglOrder,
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
      el("div", {}, `Penyakit terkait (dari Assessment): ${klinis.penyakit.length ? klinis.penyakit.map((id) => (PENYAKIT_NAMA[id] || id)).join(", ") : "tidak ada"}${klinis.hamil ? " · hamil" : ""}`),
      kurang.length ? el("div", { class: "sa-kecil" }, "Tidak terbaca: " + kurang.join(", ") + " — isi manual di SIHA.") : null,
      el("div", { class: "sa-kecil" }, "Sekarang buka SIHA → Kunjungan Pasien → pasien ini → tiap form tekan AUTO SIHA."),
      el("button", { onclick: tutupPanel }, "Tutup"),
    ]);
  }

  // ───────────────────────── 5. Sisi SIHA: isi form (Kendo, di iframe) ─────────────────────────

  function halamanSiha() {
    return /(^|\.)sihapims2\.kemkes\.go\.id$/i.test(location.hostname);
  }
  const jendela = () => (typeof unsafeWindow !== "undefined" ? unsafeWindow : window);
  function cariEl(id) {
    if (id.includes("|")) {
      for (const a of id.split("|")) { const x = cariEl(a); if (x) return x; }
      return null;
    }
    if (id.endsWith("*")) return document.querySelector(`[id^="${id.slice(0, -1)}"]`);
    return document.getElementById(id);
  }
  function tandai(x) {
    if (x) x.classList.add("siha-auto-terisi");
  }
  function widget(el) {
    const $ = jendela().jQuery;
    if (!$ || !el) return null;
    const d = $(el).data() || {};
    const k = Object.keys(d).find((x) => /^kendo(ComboBox|DropDownList|DatePicker)$/.test(x));
    return k ? d[k] : null;
  }
  const kosong = (v) => v === null || v === undefined || v === "";

  function isiCombo(id, nilai) {
    const el = cariEl(id);
    const w = widget(el);
    if (!w) return `✗ ${id}: kolom tidak ditemukan`;
    const kini = w.value();
    if (String(kini) === String(nilai)) return `• ${id}: sudah sesuai`;
    if (!kosong(kini) && !/^(kajian_\d+_id|risiko_id|sedia_test_id)$/.test(el.id)) return `• ${id}: sudah berisi, dibiarkan`;
    w.value(String(nilai));
    if (String(w.value()) !== String(nilai)) return `✗ ${id}: pilihan ${nilai} tidak ada`;
    w.trigger("change");
    tandai(w.wrapper && w.wrapper[0]);
    return `✓ ${id.split("|")[0]}`;
  }
  function isiTanggal(id, tgl) {
    if (!tgl) return `– ${id}: tanggal tidak ada di antrean`;
    const el = cariEl(id);
    const w = widget(el);
    if (!w) return `✗ ${id}: kolom tidak ditemukan`;
    if (w.value()) return `• ${id}: sudah berisi, dibiarkan`;
    w.value(new Date(tgl.y, tgl.m - 1, tgl.d));
    w.trigger("change");
    tandai(w.wrapper && w.wrapper[0]);
    return `✓ ${id}`;
  }
  function isiTeks(id, nilai) {
    const el = cariEl(id);
    if (!el) return `✗ ${id}: kolom tidak ditemukan`;
    if (!nilai) return `– ${id}: data kosong`;
    if (rapikan(el.value)) return `• ${id}: sudah berisi, dibiarkan`;
    el.value = nilai;
    const $ = jendela().jQuery;
    if ($) $(el).trigger("input").trigger("change");
    tandai(el);
    return `✓ ${id}`;
  }
  function centang(el) {
    if (!el) return false;
    if (el.checked) return true;
    el.checked = true;
    const $ = jendela().jQuery;
    if ($) $(el).trigger("change");
    else el.dispatchEvent(new Event("change", { bubbles: true }));
    tandai(el.parentElement);
    return true;
  }
  function isiCek(id) {
    const el = cariEl(id);
    if (!el) return `✗ ${id}: kolom tidak ditemukan`;
    if (el.checked) return `• ${id}: sudah dicentang`;
    centang(el);
    return `✓ ${id}`;
  }
  function labelCek(el) {
    const l = el.id && document.querySelector(`label[for="${el.id}"]`);
    return rapikan(l ? l.textContent : el.parentElement ? el.parentElement.textContent : "");
  }
  const tunggu = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Jalankan rencana pada form di frame ini. Tidak pernah menekan Simpan. */
  async function jalankanRencana(r) {
    const lap = [];
    for (const [id, v] of Object.entries(r.combo || {})) lap.push(isiCombo(id, v));
    for (const [id, v] of Object.entries(r.comboAtauCek || {})) {
      const x = cariEl(id);
      lap.push(x && !widget(x) && x.type === "checkbox" ? isiCek(id) : isiCombo(id, v));
    }
    for (const [id, v] of Object.entries(r.tanggal || {})) lap.push(isiTanggal(id, v));
    for (const [id, v] of Object.entries(r.teks || {})) lap.push(isiTeks(id, v));
    for (const id of r.cek || []) lap.push(isiCek(id));
    if (r.cekKelompok && r.cekKelompok.length) {
      const sudah = [...document.querySelectorAll('[id^="kelompok_populasi_id_"]')].some((x) => x.checked);
      if (sudah) lap.push("• kelompok populasi: sudah dipilih, dibiarkan");
      else for (const id of r.cekKelompok) lap.push(isiCek(id));
    }
    for (const re of r.cekLabel || []) {
      const el = [...document.querySelectorAll("input[type=checkbox]")].find((x) => re.test(labelCek(x)));
      if (el) lap.push(el.checked ? `• ${labelCek(el)}: sudah dicentang` : (centang(el), `✓ ${labelCek(el)}`));
    }
    if (r.cekTunda && r.cekTunda.length) {
      await tunggu(600);
      for (const id of r.cekTunda) lap.push(isiCek(id));
    }
    return lap.concat((r.catatan || []).map((c) => "ℹ " + c));
  }

  function ringkasPasien(e) {
    const p = e.pasien;
    return `${p.jk || "?"} · lahir ${formatTanggal(p.tglLahir) || "?"} · NIK ${p.nik ? p.nik.slice(0, 4) + "…" + p.nik.slice(-4) : "?"} · HIV: ${e.tes.hasil || "belum ada"}`;
  }
  function itemAntrean(e, aksi) {
    return el("div", { class: "sa-item" },
      el("b", {}, e.pasien.nama || "(tanpa nama)"),
      el("div", { class: "sa-kecil" }, ringkasPasien(e)),
      ...aksi
    );
  }
  function tombolHapus(e, ulang) {
    return el("button", { onclick: () => { simpanAntrean(bacaAntrean().filter((x) => x.id !== e.id)); ulang(); } }, "Selesai/hapus");
  }

  /** Panel di dalam form SIHA yang dikenali. */
  function panelForm(form) {
    const a = bacaAntrean();
    const cocok = cocokkanEntri(a, document.body.innerText);
    const ulang = () => panelForm(form);
    const isi = [el("h3", {}, `AUTO SIHA · ${form.nama}`)];
    if (!a.length) isi.push(el("div", {}, "Antrean kosong. Di Smartplus, buka pasien yang dicek HIV lalu tekan 🧪 SIHA."));
    const urut = cocok ? [cocok, ...a.filter((x) => x !== cocok)] : a;
    if (a.length && !cocok && form.rencana !== rencanaCariNik) isi.push(el("div", { class: "sa-kecil" }, "⚠ Tidak ada pasien antrean yang NIK/No.RM-nya cocok dengan form ini. Pastikan memilih pasien yang benar."));
    for (const e of urut) {
      isi.push(itemAntrean(e, [
        e === cocok ? el("div", { class: "sa-kecil" }, "✔ cocok dengan pasien di form ini") : null,
        el("button", { class: e === cocok || !cocok ? "sa-utama" : "", onclick: () => isiFormIni(form, e) }, "Isi form ini"),
        tombolHapus(e, ulang),
      ]));
    }
    isi.push(el("div", { class: "sa-kecil" }, "Script tidak menekan Simpan. Kolom kuning = diisi script."));
    isi.push(el("button", { onclick: tutupPanel }, "Tutup"));
    bukaPanel(isi);
  }
  async function isiFormIni(form, e) {
    bukaPanel([el("h3", {}, form.nama), el("div", {}, "Mengisi…")]);
    let lap;
    try { lap = await jalankanRencana(form.rencana(e)); } catch (err) { lap = ["✗ Gagal: " + err.message]; }
    bukaPanel([
      el("h3", {}, `${form.nama}: ${e.pasien.nama || ""}`),
      ...lap.map((l) => el("div", {}, l)),
      el("div", { class: "sa-kecil" }, "Periksa, lengkapi sisanya, lalu klik Simpan sendiri."),
      el("button", { onclick: () => panelForm(form) }, "Kembali"),
      el("button", { onclick: tutupPanel }, "Tutup"),
    ]);
  }

  /** Panel di halaman utama SIHA (bukan form): antrean + petunjuk alur. */
  function panelSiha() {
    const a = bacaAntrean();
    const isi = [el("h3", {}, `AUTO SIHA v${VERSI}`)];
    if (!a.length) isi.push(el("div", {}, "Antrean kosong. Di Smartplus, buka pasien yang dicek HIV lalu tekan 🧪 SIHA."));
    for (const e of a) isi.push(itemAntrean(e, [tombolHapus(e, panelSiha)]));
    isi.push(
      el("div", { class: "sa-kecil" },
        "Alur: Kunjungan Pasien → Lihat pasien → tab Pemeriksaan HIV → Edit Kajian Tingkat Risiko → tab Permohonan & Hasil LAB → Buat Permohonan. " +
        "Setelah hasil lab keluar: Pemeriksaan HIV → Diagnosis HIV. Di setiap form, tekan AUTO SIHA."),
      el("div", { class: "sa-kecil" }, `Antrean terhapus otomatis setelah ${MASA_SIMPAN_JAM} jam.`)
    );
    if (a.length) isi.push(el("button", { onclick: () => { simpanAntrean([]); panelSiha(); } }, "Kosongkan antrean"));
    isi.push(el("button", { onclick: tutupPanel }, "Tutup"));
    bukaPanel(isi);
  }
  /** Sembunyikan tombol di halaman induk saat form dibuka (tombol form ada di dalam iframe). */
  function pantauFormTerbuka() {
    setInterval(() => {
      const b = document.getElementById("siha-auto-btn");
      if (!b) return;
      const adaForm = [...document.querySelectorAll(".k-window iframe")].some((f) => {
        try { return f.offsetParent && formUntukPath(f.contentWindow.location.pathname); } catch (_) { return false; }
      });
      b.style.display = adaForm ? "none" : "";
      if (adaForm) tutupPanel();
    }, 1000);
  }

  // ───────────────────────── 5b. Jalur cepat Claude (v0.4.0) ─────────────────────────
  // Claude mengirim 1 perintah (CustomEvent "siha-auto-perintah", detail = JSON teks) ke dokumen form (iframe)
  // dan menerima 1 jawaban ("siha-auto-hasil"). Bekerja di mode page maupun content. Tetap tidak menekan Simpan.

  /** Nilai kolom form saat ini (untuk verifikasi dalam 1 langkah). */
  function bacaNilaiForm() {
    const nilai = {};
    for (const x of document.querySelectorAll("input[id], select[id]")) {
      const w = widget(x);
      if (w) {
        const v = w.value();
        if (!kosong(v)) nilai[x.id] = w.text ? `${v} (${rapikan(w.text())})` : v instanceof Date ? formatTanggal(tanggalHariIni(v), "dmy/") : String(v);
      }
    }
    const dicentang = [...document.querySelectorAll("input[type=checkbox]:checked, input[type=radio]:checked")].map((x) => x.id || labelCek(x));
    return { nilai, dicentang };
  }
  async function jalankanPerintah(p) {
    const form = formUntukPath(location.pathname);
    const aksi = (p && p.aksi) || "info";
    if (aksi === "info") return { ok: true, versi: VERSI, form: form ? form.nama : null };
    if (aksi === "baca") return { ok: true, form: form ? form.nama : null, ...bacaNilaiForm() };
    if (aksi === "identitas") return { ok: true, form: form ? form.nama : null, ...cekIdentitasTeks(document.body.innerText, normalkanData(p.data).pasien) };
    if (aksi !== "isi") return { ok: false, pesan: "aksi tidak dikenal: " + aksi };
    if (!form) return { ok: false, pesan: "Form SIHA tidak dikenali di frame ini" };
    const e = normalkanData(p.data);
    if (form.rencana !== rencanaCariNik && !p.lewatiCekIdentitas) {
      const c = cekIdentitasTeks(document.body.innerText, e.pasien);
      if (!c.cocok) return { ok: false, form: form.nama, identitas: c, pesan: "Identitas tidak cocok / tidak terlihat di form. Tidak diisi." };
    }
    const laporan = await jalankanRencana(form.rencana(e));
    return { ok: !laporan.some((l) => l.startsWith("✗")), form: form.nama, laporan, ...bacaNilaiForm() };
  }
  function pasangJembatan() {
    document.addEventListener("siha-auto-perintah", async (ev) => {
      let p;
      try { p = JSON.parse(ev.detail); } catch (_) { return; }
      let h;
      try { h = await jalankanPerintah(p); } catch (err) { h = { ok: false, pesan: "Gagal: " + err.message }; }
      document.dispatchEvent(new CustomEvent("siha-auto-hasil", { detail: JSON.stringify({ id: p.id, ...h }) }));
    });
    try { jendela().SIHA_AUTO = { versi: VERSI }; } catch (_) { /* mode content: cukup lewat event */ }
  }

  // ───────────────────────── 6. Boot ─────────────────────────

  const UJI = typeof globalThis !== "undefined" && globalThis.__SIHA_AUTO_TEST__;
  if (UJI) {
    globalThis.__SIHA_AUTO_TEST__.api = {
      uraiTanggal, formatTanggal, normalJK, nilaiLabel, gabungTitikDua, teksHalamanLengkap, uraiIdentitasSmartplus, ambilAsesmen, hasilHiv, cariTesHiv,
      buangKedaluwarsa, gabungAntrean, pilihOpsi, deteksiPenyakit, deteksiHamil, kelompokPopulasi,
      rencanaKajian, rencanaPermohonan, rencanaDiagnosis, rencanaKunjungan, rencanaCariNik, formUntukPath, cocokkanEntri,
      jalankanRencana, tglDariInput, normalkanData, cekIdentitasTeks, jalankanPerintah,
    };
    return;
  }
  if (document.documentElement.hasAttribute("data-siha-auto")) return;
  document.documentElement.setAttribute("data-siha-auto", VERSI);

  const diFrame = window.top !== window.self;
  if (halamanSiha()) {
    const form = formUntukPath(location.pathname);
    if (diFrame && !form) return; // iframe lain di SIHA: tidak perlu tombol
    pasangJembatan();
    if (form) tombolUtama("AUTO SIHA", () => panelForm(form));
    else { tombolUtama("AUTO SIHA", panelSiha); pantauFormTerbuka(); }
    if (typeof GM_addValueChangeListener === "function") {
      GM_addValueChangeListener(KUNCI_ANTREAN, (_k, _lama, _baru, jauh) => {
        if (jauh && document.getElementById("siha-auto-panel")) (form ? panelForm(form) : panelSiha());
      });
    }
  }
  // v0.3.0: tombol 🧪 SIHA di Smartplus dihapus atas permintaan dokter (Claude yang membaca Smartplus & mengisi SIHA).
})();
