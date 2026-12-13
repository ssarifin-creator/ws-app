# WS POS

Aplikasi POS ini dipisah menjadi dua proyek mandiri:

- `pos_frontend`: frontend statis dan server web lokal.
- `pos_backend`: API Express dan koneksi PostgreSQL.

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

Tautan **Daftar** pada halaman login membuka formulir pendaftaran grosir. Formulir menyimpan profil ke `ws_pos.grosir`, membuat akun pemilik di `ws_pos.users`, lalu menghubungkan keduanya melalui `users.grosir_id`. Foto toko opsional menerima JPG, PNG, atau WebP hingga 2 MB. Akun baru harus membuka tautan verifikasi email sebelum dapat login. Akun lama yang belum diverifikasi dapat meminta tautan melalui tombol di halaman login setelah mengisi email dan password. Tautan berlaku 24 jam dan hanya dapat digunakan sekali; pengiriman ulang dibatasi satu kali per menit.

Atur `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, dan `SMTP_FROM` di `pos_backend/.env` berdasarkan penyedia email SMTP Anda. Jangan menyimpan kredensial pada frontend atau mengirimkannya melalui chat. Salin format dari `pos_backend/.env.example`, lalu mulai ulang backend setelah konfigurasi berubah. Jika pengiriman gagal setelah pendaftaran akun tersimpan, perbaiki SMTP lalu gunakan tombol verifikasi pada halaman login. Endpoint pendaftaran dibatasi lima percobaan per IP dalam 15 menit; batasi aplikasi ke jaringan tepercaya jika pendaftaran publik tetap aktif.

Tabel POS dan indeks dibuat otomatis saat API pertama kali digunakan. Semua tabel POS berada di skema PostgreSQL `ws_pos` dalam database `ws_app`; tabel lama di `public` dipindahkan otomatis saat inisialisasi. Tabel `ws_pos.grosir` menyimpan `grosir_id`, `nama_grosir`, `no_telp`, `alamat`, `owner`, dan `foto_toko`; inisialisasi otomatis mengganti nama `mst_grosir` menjadi `grosir` tanpa menghapus data. Master User menggunakan tabel `ws_pos.users` dengan kolom `email`, `password_hash`, dan `email_verified_at`; password baru disimpan dalam bentuk hash bcrypt. Token verifikasi disimpan dalam bentuk hash di `ws_pos.email_verification_tokens`. Migrasi menandai akun yang sudah ada sebagai belum terverifikasi sehingga pemiliknya harus memverifikasi alamat email sebelum login berikutnya. Sesi login berlaku maksimal 8 jam dan disimpan di memori, sehingga pengguna harus login kembali setelah server dimulai ulang. Jika `SESSION_SECRET` kosong, server membuat secret acak saat mulai; untuk menetapkan secret sendiri, gunakan nilai acak minimal 32 byte. Untuk layanan PostgreSQL yang mewajibkan SSL, atur `DB_SSL=true` di `pos_backend/.env`. Password `root` yang dipakai untuk koneksi lokal ini lemah; ganti sebelum aplikasi dipakai di luar mesin pengembangan.

Tabel operasional `ws_pos` menggunakan `grosir_id` sebagai pemilik data, termasuk master customer/produk/supplier, akun, penjualan dan rinciannya, retur, purchase order dan rinciannya, serta kunjungan bila tabel tersebut tersedia. API master, transaksi, retur, dashboard, dan laporan hanya menampilkan data grosir akun yang sedang login. Foreign key gabungan menjaga relasi antarbaris tetap berada di grosir yang sama; akun baru di Master User mewarisi grosir pembuatnya. Data operasional lama dan akun yang sebelumnya belum terhubung dipindahkan ke Grosir ID 1 sesuai pemetaan yang dipilih.

Rincian purchase order memiliki `qty_jual` untuk jumlah terjual bersih yang dialokasikan FIFO ke penerimaan PO. `quantity` tetap berarti jumlah dipesan dan `received_quantity` tetap berarti jumlah diterima; retur mengurangi `qty_jual` pada alokasi PO asal. Penjualan dari stok awal atau unit yang tidak tercatat sebagai penerimaan PO tetap diizinkan, tetapi tidak menambah `qty_jual`. Harga modal `products.cost` diperbarui dari `unit_cost` saat barang diterima. Penjualan sebelum migrasi tidak direkonstruksi ke alokasi PO baru.

Form edit profil grosir disimpan di `pos_frontend/public/master/mst_grosir.html` dan dapat dibuka setelah login melalui menu **Profile** sebelum **Ringkasan**. Form mengubah profil terkait akun yang sedang masuk, termasuk nama grosir, nama pemilik, nomor telepon, alamat, dan foto toko. Halaman Donasi SPA dan entry point-nya berada di `pos_frontend/public/donasi/`; URL `/donasi/` membukanya di dalam shell aplikasi. Form login, master, transaksi, laporan, stylesheet, dan gambar lainnya berada di `pos_frontend/public/`. API data aplikasi memerlukan sesi login; endpoint pendaftaran, login, pengiriman/verifikasi email, status sesi, logout, dan health tersedia tanpa sesi. Login belum memiliki pembatasan percobaan, jadi jalankan di jaringan lokal/tepercaya dan tambahkan rate limiting serta HTTPS sebelum dipublikasikan ke jaringan umum.

Menu **Tentang** pada menu utama menjelaskan fungsi WS POS, fitur operasionalnya, pemisahan data berdasarkan grosir, serta profil pendidikan dan pengalaman kerja pengembang. Markup halamannya dipisahkan di `pos_frontend/public/tentang/index.html`, sedangkan foto pengembang disimpan di `pos_frontend/public/tentang/foto_ss.jpeg`; keduanya dimuat ke dalam shell aplikasi.

Logo Wisdom Sun untuk tab browser, halaman masuk, navigasi aplikasi, dan dokumen cetak menggunakan `pos_frontend/public/images/wisdom-sun-logo.png`, yang disamakan dengan aset dari folder `Image`.

Kolom `ws_pos.grosir.tgl_akses` menyimpan waktu login terakhir (`TIMESTAMPTZ`) dan hanya diperbarui setelah email dan password berhasil diverifikasi. Nilainya juga dikirim pada respons API profil grosir.
