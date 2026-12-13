# WS Distribusi

MVP aplikasi operasional distributor yang berdiri sendiri dan terpisah dari WS POS. Struktur project memisahkan REST API di `backend/` dan web frontend di `frontend/`.

## Fitur

- Admin pertama membuat profil distributor utama. Distributor berikutnya dapat mendaftar secara mandiri; setiap akun admin hanya dapat mengakses data distributor miliknya.
- Master produk, pelanggan, dan supplier.
- Penerimaan pembelian menambah stok dan memperbarui modal rata-rata tertimbang.
- Penjualan mengurangi stok, menerima pembayaran awal, dan mencatat saldo piutang.
- Pencatatan pembayaran piutang dan retur parsial dengan pengembalian stok.
- Dashboard stok menipis, penjualan hari ini, piutang, serta laporan penjualan/pembelian/retur.

## Persiapan database

Buat database PostgreSQL khusus yang tidak digunakan oleh WS POS:

```sql
CREATE DATABASE ws_distribusi;
```

Salin `backend/.env.example` menjadi `backend/.env`, lalu isi `DATABASE_URL` dan `SESSION_SECRET` dengan nilai lokal Anda. Backend membuat tabel aplikasi saat pertama kali dijalankan. Jangan commit file `.env`.

## Menjalankan aplikasi di Windows

Terminal backend:

```powershell
Set-Location D:\app-dev\WS-APP\WS-DISTRIBUSI\backend
npm.cmd install
npm.cmd start
```

Terminal frontend:

```powershell
Set-Location D:\app-dev\WS-APP\WS-DISTRIBUSI\frontend
npm.cmd start
```

Buka `http://localhost:8081`. Pada penggunaan pertama, buat akun admin dan profil distributor. Setelah itu, admin distributor baru dapat mendaftar melalui tautan di halaman login; data operasional dipisahkan per distributor. Frontend memakai API `http://localhost:3100`; ubah `frontend/public/config.js` jika API berjalan pada alamat lain. Jika alamat frontend berubah, samakan `FRONTEND_ORIGIN` di konfigurasi backend.

Penjualan yang sudah dibayar berlebih akibat retur menampilkan nilai pengembalian dana yang perlu ditangani; aplikasi ini belum mencatat transaksi kas refund secara terpisah.
