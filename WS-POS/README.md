# WS POS

Aplikasi POS ini dipisah menjadi dua proyek mandiri:

- `pos_frontend`: frontend statis dan server web lokal.
- `pos_backend`: API Express dan koneksi PostgreSQL.

Pendaftaran toko dan halaman pendaftaran aplikasi menerima kode referensi Agen WS opsional (`referralCode`). Kode agen aktif tersimpan di `ws_pos.grosir.referral_code` (serta distributor jika mendaftar WS Distribusi melalui halaman pendaftaran aplikasi). Konfigurasi database agen dan perhitungan fee dijelaskan pada [modul Agen WS](../administrator/README.md#agen-ws). Sertakan folder `shared` saat deployment backend.

Menu **Pembayaran Sewa** menampilkan harga POS dan rekening pengembang dari **Master > Setup Sistem** Administrator. Harga serta rekening harus lengkap sebelum client dapat mengunggah bukti JPG/PNG/WebP maksimal 2 MB, tanggal, periode, dan referensi unik. Nominal mengikuti paket yang dipilih; jika harga atau rekening berubah setelah halaman dibuka, muat ulang atau hubungi administrator jika sudah transfer. Status awal menunggu konfirmasi; Administrator memeriksa lewat **Agen WS > Transaksi > Konfirmasi Pembayaran**. Client tanpa agen juga didukung; fee hanya dihitung setelah konfirmasi untuk client yang terhubung ke agen. Riwayat dibatasi ke grosir sesi aktif. Jalankan setup Administrator dan mulai ulang backend setelah pembaruan; lihat [API pembayaran sewa](../administrator/README.md#api-pembayaran-sewa).

Setiap bukti yang berhasil disimpan mengirim email pemberitahuan ke `ssarifin@gmail.com` melalui SMTP backend POS; konfigurasikan variabel SMTP seperti untuk reset password. Email hanya pemberitahuan, bukan konfirmasi pembayaran atau lampiran bukti. Jika pengiriman gagal, bukti tetap tersimpan dan pengguna diminta menghubungi Administrator tanpa mengirim ulang; email tidak dicoba ulang otomatis.

## Menjalankan aplikasi

Pastikan Node.js dan PostgreSQL tersedia, lalu buat database `ws_app`.

### Backend

Buka terminal pertama:

```powershell
Set-Location pos_backend
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Sesuaikan `DATABASE_URL` di `pos_backend/.env`, kemudian jalankan:

```powershell
npm.cmd install
npm.cmd start
```

API berjalan di `http://localhost:3000`. Jika alamat frontend berbeda dari default, sesuaikan `FRONTEND_ORIGIN` di `.env`.

### Konfirmasi donasi

Di Windows, tombol Donasi menggunakan Outlook klasik untuk membuka draf ke `ssarifin@gmail.com` dengan rincian donasi dan bukti transfer terlampir. Pastikan Outlook klasik desktop terpasang dan profil email sudah dikonfigurasi. Periksa draf lalu tekan Kirim di Outlook; aplikasi tidak mengirim email tanpa tindakan pengguna. SMTP tidak diperlukan.

### Frontend

Buka terminal kedua dari folder proyek, lalu jalankan:

```powershell
Set-Location pos_frontend
npm.cmd start
```

Buka `http://localhost:8080`. Untuk menghubungkan frontend ke alamat API lain, ubah `POS_API_URL` di `pos_frontend/public/config.js`.

Tautan **Daftar** pada halaman login membuka formulir pendaftaran grosir. Formulir menyimpan profil ke `ws_pos.grosir`, membuat akun pemilik di `ws_pos.users`, lalu menghubungkan keduanya melalui `users.grosir_id`. Foto toko opsional menerima JPG, PNG, atau WebP hingga 2 MB. Akun dapat langsung login tanpa verifikasi email.

Fitur **Lupa password?** mengirim tautan reset yang berlaku satu jam dan hanya dapat digunakan sekali; reset membatalkan semua sesi akun. Pengiriman dibatasi satu kali per akun per menit dan permintaan reset dibatasi per IP. Untuk fitur ini, atur `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, dan `SMTP_FROM` di `pos_backend/.env`, serta `FRONTEND_ORIGIN` ke alamat frontend yang digunakan penerima email. Jangan menyimpan kredensial pada frontend atau mengirimkannya melalui chat. Salin format dari `pos_backend/.env.example`, lalu mulai ulang backend setelah konfigurasi berubah. SMTP tidak diperlukan untuk login atau pendaftaran. Endpoint pendaftaran dibatasi lima percobaan per IP dalam 15 menit; batasi aplikasi ke jaringan tepercaya jika pendaftaran publik tetap aktif.

Tabel POS dan indeks dibuat otomatis saat API pertama kali digunakan. Semua tabel POS berada di skema PostgreSQL `ws_pos` dalam database `ws_app`; tabel lama di `public` dipindahkan otomatis saat inisialisasi. Tabel `ws_pos.grosir` menyimpan `grosir_id`, `nama_grosir`, `no_telp`, `alamat`, `owner`, dan `foto_toko`; inisialisasi otomatis mengganti nama `mst_grosir` menjadi `grosir` tanpa menghapus data. Master User menggunakan tabel `ws_pos.users`; password disimpan dalam bentuk hash bcrypt dan token reset dalam bentuk hash di `ws_pos.password_reset_tokens`. Data verifikasi lama tidak dihapus, tetapi tidak lagi diwajibkan untuk login. Sesi login berlaku maksimal 8 jam dan disimpan di memori, sehingga pengguna harus login kembali setelah server dimulai ulang. Jika `SESSION_SECRET` kosong, server membuat secret acak saat mulai; untuk menetapkan secret sendiri, gunakan nilai acak minimal 32 byte. Untuk layanan PostgreSQL yang mewajibkan SSL, atur `DB_SSL=true` di `pos_backend/.env`. Password `root` yang dipakai untuk koneksi lokal ini lemah; ganti sebelum aplikasi dipakai di luar mesin pengembangan.

Tabel operasional `ws_pos` menggunakan `grosir_id` sebagai pemilik data, termasuk master customer/produk/supplier, akun, penjualan dan rinciannya, retur, purchase order dan rinciannya, serta kunjungan bila tabel tersebut tersedia. API master, transaksi, retur, dashboard, dan laporan hanya menampilkan data grosir akun yang sedang login. Foreign key gabungan menjaga relasi antarbaris tetap berada di grosir yang sama; akun baru di Master User mewarisi grosir pembuatnya. Data operasional lama dan akun yang sebelumnya belum terhubung dipindahkan ke Grosir ID 1 sesuai pemetaan yang dipilih.

Rincian purchase order memiliki `qty_jual` untuk jumlah terjual bersih yang dialokasikan FIFO ke penerimaan PO. `quantity` tetap berarti jumlah dipesan dan `received_quantity` tetap berarti jumlah diterima; retur mengurangi `qty_jual` pada alokasi PO asal. Penjualan dari stok awal atau unit yang tidak tercatat sebagai penerimaan PO tetap diizinkan, tetapi tidak menambah `qty_jual`. Harga modal `products.cost` diperbarui dari `unit_cost` saat barang diterima. Penjualan sebelum migrasi tidak direkonstruksi ke alokasi PO baru.

Form edit profil grosir disimpan di `pos_frontend/public/master/mst_grosir.html` dan dapat dibuka setelah login melalui menu **Profile** sebelum **Ringkasan**. Form mengubah profil terkait akun yang sedang masuk, termasuk nama grosir, nama pemilik, nomor telepon, alamat, dan foto toko. Halaman Donasi SPA dan entry point-nya berada di `pos_frontend/public/donasi/`; URL `/donasi/` membukanya di dalam shell aplikasi. Form login, master, transaksi, laporan, stylesheet, dan gambar lainnya berada di `pos_frontend/public/`. API data aplikasi memerlukan sesi login; endpoint pendaftaran, login, reset password, status sesi, logout, dan health tersedia tanpa sesi. Login belum memiliki pembatasan percobaan, jadi jalankan di jaringan lokal/tepercaya dan tambahkan rate limiting serta HTTPS sebelum dipublikasikan ke jaringan umum.

Menu **Tentang** pada menu utama menjelaskan fungsi WS POS, fitur operasionalnya, pemisahan data berdasarkan grosir, serta profil pendidikan dan pengalaman kerja pengembang. Markup halamannya dipisahkan di `pos_frontend/public/tentang/index.html`, sedangkan foto pengembang disimpan di `pos_frontend/public/tentang/foto_ss.jpeg`; keduanya dimuat ke dalam shell aplikasi.

Logo Wisdom Sun untuk tab browser, halaman masuk, navigasi aplikasi, dan dokumen cetak menggunakan `pos_frontend/public/images/wisdom-sun-logo.png`, yang disamakan dengan aset dari folder `Image`.

Kolom `ws_pos.grosir.tgl_akses` menyimpan waktu login terakhir (`TIMESTAMPTZ`) dan hanya diperbarui setelah email dan password berhasil diverifikasi. Nilainya juga dikirim pada respons API profil grosir.

Pengelolaan pusat user dan grosir tersedia di [Administrator WS](../administrator/README.md). Jika email, password, atau grosir user diubah, atau user dihapus melalui administrator, sesi user tidak berlaku pada permintaan berikutnya.
# Masa trial

Pendaftaran trial baru mengikuti jumlah hari di **Master > Setup Sistem** Administrator. Setelah masa trial berakhir, pengguna tetap dapat login untuk mengakses pembayaran sewa dan chat, tetapi operasi lainnya dibatasi sampai pembayaran POS dikonfirmasi. Perubahan pengaturan tidak mengubah trial yang sudah berjalan. Jalankan setup Administrator, konfigurasi `ADMIN_DATABASE_URL` pada backend POS, lalu mulai ulang backend setelah pembaruan.

