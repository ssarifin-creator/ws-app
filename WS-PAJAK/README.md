# WS Pajak

MVP administrasi pajak terpisah dari proyek WS lainnya. Aplikasi memakai PostgreSQL `ws_app` dengan semua tabel pada schema `ws_pajak`.

## Fitur

- Setup admin pertama dan login.
- Profil wajib pajak (nama, NPWP/NIK, alamat, kontak).
- Register pajak per periode dan jenis pajak: kewajiban atau kredit pajak.
- Pencatatan pembayaran yang dibatasi saldo kewajiban bersih.
- Laporan per periode untuk kewajiban, kredit, pembayaran, dan saldo.

Nilai dasar dan pajak dimasukkan pengguna; aplikasi tidak menentukan tarif atau perlakuan pajak menurut peraturan, tidak membuat SPT, dan tidak mengirim e-filing. Tinjau data dan kewajiban dengan petugas pajak sebelum digunakan untuk pelaporan resmi. Catatan yang disimpan bersifat audit; untuk koreksi, tambahkan catatan penyesuaian, jangan mengubah riwayat.

## Database dan konfigurasi

Schema dibuat otomatis saat API pertama kali digunakan; dapat pula dibuat manual:

```sql
CREATE SCHEMA IF NOT EXISTS ws_pajak;
```

Salin `backend/.env.example` menjadi `backend/.env`, isi `DATABASE_URL` ke database `ws_app`, dan ganti `SESSION_SECRET` dengan secret acak minimal 32 byte. Semua tabel dirujuk dengan nama schema `ws_pajak` secara eksplisit, tidak bergantung pada `search_path`. Jangan commit `.env`.

## Menjalankan di Windows

Backend:

```powershell
Set-Location D:\app-dev\WS-APP\WS-PAJAK\backend
npm.cmd install
npm.cmd start
```

Frontend:

```powershell
Set-Location D:\app-dev\WS-APP\WS-PAJAK\frontend
npm.cmd start
```

Buka `http://localhost:8084`; API berjalan di `http://localhost:3112`. Samakan `FRONTEND_ORIGIN` dengan alamat frontend jika port atau origin diubah.
