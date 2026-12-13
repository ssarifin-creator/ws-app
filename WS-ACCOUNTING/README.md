# WS Accounting

Aplikasi akuntansi berbasis double-entry yang berdiri sebagai proyek terpisah dari aplikasi WS lainnya.

## Modul MVP

- Login admin dan setup akun pertama.
- Daftar akun dengan kategori aset, liabilitas, ekuitas, pendapatan, dan beban.
- Jurnal umum yang hanya tersimpan jika total debit sama dengan kredit.
- Buku besar, neraca saldo, laporan laba rugi, dan neraca.
- COA awal berbahasa Indonesia; transaksi jurnal yang sudah dicatat tidak dapat diedit atau dihapus.

## Database dan konfigurasi

Aplikasi memakai database PostgreSQL `ws_app` dan schema `ws_acc`. Schema tersebut harus sudah dibuat:

```sql
CREATE SCHEMA IF NOT EXISTS ws_acc;
```

Salin `backend/.env.example` menjadi `backend/.env`, isi `DATABASE_URL` untuk database `ws_app`, dan ganti `SESSION_SECRET` dengan secret acak minimal 32 byte. Backend menyebut seluruh tabel dengan schema `ws_acc` secara eksplisit, sehingga konfigurasi `search_path` koneksi tidak mengalihkan tabel ke schema aplikasi lain. Jangan commit `.env`.

Backend membuat tabel dan COA awal saat endpoint pertama dipanggil.

## Menjalankan di Windows

Terminal backend:

```powershell
Set-Location D:\app-dev\WS-APP\WS-ACCOUNTING\backend
npm.cmd install
npm.cmd start
```

Terminal frontend:

```powershell
Set-Location D:\app-dev\WS-APP\WS-ACCOUNTING\frontend
npm.cmd start
```

Buka `http://localhost:8082`. Backend berjalan pada `http://localhost:3110`. Jika port atau origin frontend diubah, samakan nilai `PORT` dan `FRONTEND_ORIGIN` pada konfigurasi backend.
