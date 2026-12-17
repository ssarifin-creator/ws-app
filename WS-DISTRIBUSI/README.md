# WS Distribusi

MVP aplikasi operasional distributor yang berdiri sendiri dan terpisah dari WS POS. Struktur project memisahkan REST API di `backend/` dan web frontend di `frontend/`.

## Fitur

- Admin pertama membuat profil distributor utama. Distributor berikutnya dapat mendaftar secara mandiri; setiap akun admin hanya dapat mengakses data distributor miliknya.
- Tabel `ws_dist.distributor` menyimpan `kode_dist` (UUID), `nama_dist`, `owner`, `alamat`, dan `no_telp`. Tabel operasional menghubungkan `dist_id` ke `kode_dist`; UOM tetap digunakan bersama.
- Master produk, pelanggan, supplier, dan satuan (`ws_dist.uom` dengan kolom `uom` dan `keterangan`). Formulir produk menyarankan UOM untuk satuan besar, tengah, dan kecil; satuan juga tetap dapat diketik. Satuan produk dicatat di `ws_dist.product_satuan` per `products.sku`; `konv1` adalah jumlah satuan tengah per satuan besar dan `konv2` jumlah satuan kecil per satuan tengah. Stok awal nol dan transaksi menggunakan `qty_besar`, `qty_tengah`, dan `qty_kecil`. Formulir produk mendukung kategori, supplier, dan foto JPG, PNG, atau WebP hingga 2 MB.
- Menu Master **UOM** menampilkan dan menambah satuan bersama semua distributor. Kode UOM baru otomatis menggunakan huruf besar; kode lama tetap dipertahankan. Keterangan dapat diedit, tetapi kode UOM tidak dapat diubah; pengisian satuan produk tetap menggunakan mekanisme sebelumnya.
- Menu Master **Biaya** mengelola jenis biaya per distributor. Pilih jenis saat mencatat pembayaran di Tools **Pencatatan Biaya**; biaya lama tanpa jenis tetap tersedia dan dapat diedit untuk memilih jenis. Jenis yang sudah digunakan tidak dapat dihapus.
- Menu Master **Driver** menyimpan driver per distributor dalam tabel `ws_dist.drivers`. Kode dibuat otomatis saat formulir dibuka dan tidak dapat diubah; nama, telepon, dan nomor SIM wajib diisi. Alamat, masa berlaku SIM, dan foto JPG/PNG/WebP hingga 2 MB bersifat opsional. Driver dapat diedit atau dinonaktifkan; data nonaktif tetap terlihat. Atur password driver dari formulir tambah/edit untuk mengaktifkan login aplikasi Android.
- Menu Master **Salesman** menyimpan data per distributor dalam tabel `ws_dist.salesmen`. Seperti Driver, kode dibuat otomatis; nama, telepon, dan nomor SIM wajib diisi, sedangkan alamat, masa berlaku SIM, dan foto JPG/PNG/WebP hingga 2 MB opsional. Password wajib untuk salesman baru dan disimpan sebagai hash; data dapat diedit atau dinonaktifkan. Data salesman lama tetap tersedia, tetapi perlu dilengkapi SIM dan password dari formulir edit untuk login Android.
- Master **Customer** mencatat salesman aktif yang menangani setiap customer. Salesman wajib dipilih saat menambah atau mengedit customer; customer baru yang didaftarkan dari aplikasi SFA otomatis terhubung ke salesman yang login. Customer lama yang belum memiliki penugasan dapat dilengkapi melalui formulir edit.
- API admin `/api/salesmen` mengelola master. Android SFA dapat login melalui `POST /api/salesman/login` dengan `phone` dan `password`, menerima cookie sesi dan profil seperti login driver, serta logout melalui `POST /api/logout`. Nomor dengan awalan `0` dan `+62` diperlakukan sama; login ditolak jika nomor dipakai beberapa salesman aktif. Akun salesman terpisah dari akun driver dan admin. Admin mengatur rute customer melalui **Tools > Register Rute**; aplikasi SFA mencatat absensi WIB, kunjungan rute maupun di luar rute, daftar customer, dan history kunjungan.
- Kode produk lokal dibuat otomatis dan tidak dapat diubah. Tombol **Pilih** pada Product umum mengisi kode, nama, dan foto produk; lengkapi satuan dan data lainnya sebelum menyimpan. Kode yang sudah digunakan oleh distributor yang sama tidak dapat ditambahkan lagi.
- Pembelian mencatat pesanan tanpa mengubah stok. Pilih produk melalui katalog, atur satuan, jumlah dan harga beli, lalu simpan atau simpan dan cetak purchase order (izinkan pop-up untuk mencetak). Menu Terima Barang mencatat penerimaan bertahap hingga jumlah pesanan, memperbarui stok dan modal rata-rata tertimbang, serta menyimpan riwayat penerimaan. Konversi pada saat pemesanan digunakan untuk penerimaan; produk dengan pesanan yang belum selesai tidak dapat diarsipkan. Pembelian lama dianggap sudah diterima dan tidak dapat diterima ulang; riwayat penerimaan terperinci dimulai dari penerimaan baru.
- Laporan pembelian menghitung nilai dan tanggal pesanan, bukan tanggal penerimaan.
- Master **Strata Diskon** mengatur diskon berdasarkan produk atau total belanja per distributor. Minimum produk dinyatakan dalam satuan besar, tengah, atau kecil; minimum total belanja dalam rupiah. Diskon berupa persen (0,01–100%) atau nominal rupiah, maksimal dua desimal. Diskon nominal produk berlaku per satuan kecil. Tanggal mulai dan selesai bersifat opsional dan berlaku inklusif berdasarkan WIB; tanggal yang kosong berarti tanpa batas. Minimum produk dan satuan yang sama atau minimum total belanja yang sama boleh digunakan kembali selama periodenya tidak bertumpang tindih. Strata lama tanpa tanggal tetap berlaku tanpa batas.
- Penjualan baru wajib memilih customer dan menampilkan stok per satuan serta total satuan kecil saat formulir dibuka. Produk yang baru ditambahkan muncul di atas daftar penjualan. Stok dapat berubah oleh transaksi lain dan diperiksa kembali saat penyimpanan; jika tidak mencukupi, pesan menampilkan stok saat itu. Penjualan memilih potongan terbesar untuk masing-masing produk berdasarkan gabungan jumlah dalam satuan kecil. Minimum total belanja dibandingkan dengan nilai sebelum diskon produk; potongan total terbesar dihitung setelah diskon produk. Kedua jenis diskon dapat digabung dan dibatasi agar harga tidak negatif. Harga dasar dan harga setelah diskon produk dibulatkan ke dua desimal per satuan. Tampilan merupakan perkiraan; server menghitung ulang saat penyimpanan, mengurangi stok, dan mencatat piutang.
- Gunakan **Simpan & Cetak** saat membuat penjualan atau **Cetak** pada daftar untuk mencetak ulang dokumen A4. Izinkan pop-up. Dokumen memakai rincian dan harga penjualan tersimpan, serta menunjukkan pembayaran, retur, piutang, dan refund terkini; nama customer serta nama, alamat, dan nomor telepon distributor mengikuti data saat dicetak. Isi alamat dan telepon pada Profile agar tercantum.
- Minimum strata mengikuti konversi produk saat transaksi disimpan. Diskon total dialokasikan secara proporsional ke rincian untuk perhitungan retur, dengan pembulatan hingga sen; seluruh retur mengembalikan tepat total penjualan. Mengubah konversi atau strata hanya memengaruhi transaksi berikutnya.
- Submenu Transaksi **Invoice** menampilkan invoice yang belum lunas dan menyediakan pencatatan pembayaran serta cetak tagihan per invoice. Tagihan memuat rincian penjualan, retur, pembayaran, dan sisa piutang terkini; izinkan pop-up untuk mencetak. Retur parsial mengembalikan stok.
- Submenu Transaksi **Retur** mencatat retur penjualan dari customer berdasarkan invoice dan menampilkan riwayat beserta barang dan alasan. Masing-masing daftar menampilkan 100 hasil terbaru; cari nomor invoice atau nama customer untuk menemukan transaksi lain. Retur juga tetap tersedia di daftar Penjualan.
- Submenu Transaksi **Pengiriman** mengelompokkan satu atau beberapa penjualan lengkap untuk satu driver aktif. Penjualan yang sudah diretur atau berada dalam pengiriman lain tidak dapat dipilih; pembatalan membebaskannya kembali. Status berjalan dari Disiapkan ke Dikirim lalu Selesai, atau dapat dibatalkan sebelum selesai. Jika penjualan diretur setelah dipilih tetapi sebelum dikirim, batalkan dan buat ulang pengiriman tanpa penjualan tersebut. Aplikasi Android driver menggunakan login khusus dan hanya dapat melihat serta memperbarui dokumen pengiriman miliknya. Isi latitude dan longitude bersama pada Master Customer agar lokasi toko dapat ditampilkan di peta offline Android; koordinat customer lama awalnya kosong. Kolom `latitude` dan `longitude` ditambahkan ke tabel `ws_dist.customers` saat backend menjalankan migrasi skema.
- Aplikasi Android mencatat absen masuk dan pulang menggunakan waktu server di `ws_dist.driver_attendance`, maksimal satu kali absen masuk per hari WIB. Absen pulang dapat dilakukan setelah lewat tengah malam. Driver harus sedang absen masuk untuk mengakses pengiriman dan history pengiriman; history hanya berisi pengiriman selesai.
- **Tools > Tracking Toko** mendaftarkan calon toko baru dan menugaskannya kepada akun driver yang digunakan sebagai supervisor. Supervisor hanya melihat toko yang ditugaskan kepadanya, dapat menampilkan pin pada peta offline, dan menandai toko dikunjungi satu kali; waktu kunjungan dicatat server. Isi latitude dan longitude bersama agar pin tersedia. Toko yang sudah ditandai dikunjungi tidak dapat diedit.
- **Tools > Register Rute** menyimpan satu salesman dan satu atau lebih hari kunjungan per customer. Mapping otomatis muncul pada rute FSA sesuai hari WIB dan digabungkan dengan rute bertanggal lama; penugasan yang sama tidak ditampilkan dua kali. Rute bertanggal lama tetap berlaku di FSA, tetapi tidak lagi dikelola melalui menu. Mapping dapat ditambah, diedit, dan dihapus; mapping salesman nonaktif tidak muncul pada rute otomatis.
- Untuk impor mapping, unduh template Excel di Register Rute, isi `kode_salesman` dan `hari` (misalnya `Senin, Rabu`) pada baris customer, lalu upload file `.xlsx` maksimal 1,5 MB dan 2.000 baris. Jangan ubah ID customer atau header; daftar kode salesman aktif ada pada sheet kedua. Baris dengan kode dan hari kosong diabaikan. Baris yang diisi memperbarui mapping customer tersebut tanpa menghapus mapping lain. Jika ada kesalahan, seluruh impor dibatalkan.
- Menu Tools **Stock Opname** membuat draft seluruh produk yang aktif saat draft dibuat, dengan jumlah fisik awal sesuai stok sistem. Formulir menampilkan stok saat dibuka; periksa semua produk, ubah jumlah fisik yang berbeda dan simpan draft sebelum konfirmasi. Draft lama yang belum lengkap tetap kosong. Selisih dibandingkan dengan stok saat draft dibuat, dalam satuan kecil. Konfirmasi menyesuaikan stok seluruh produk secara atomik dan mengunci dokumen; jika stok atau satuan berubah sejak draft dibuat, buat draft baru agar transaksi lain tidak tertimpa. Dokumen menampilkan stok sistem, hasil fisik, selisih, serta tempat tanda tangan Dihitung, Diperiksa, dan Disetujui. Produk yang ditambahkan setelah draft dibuat memerlukan opname baru.
- Dashboard stok menipis, penjualan hari ini, piutang, serta laporan penjualan/pembelian/retur.
- Menu Laporan memuat laporan operasional dan rugi laba. Rugi laba menghitung penjualan dan retur berdasarkan tanggal masing-masing, dikurangi HPP dan biaya operasional yang dicatat manual per distributor. HPP dihitung dari harga modal produk saat laporan dijalankan, sesuai jumlah dan satuan transaksi; perubahan modal produk akan ikut mengubah HPP transaksi lama. Laporan bersifat akrual penjualan, bukan arus kas; pembelian PO bukan biaya dan biaya operasional tidak otomatis terhubung ke WS Accounting.
- Tools **Pencatatan Biaya** mencatat tanggal bayar, jenis biaya, nominal, dan keterangan opsional serta menyediakan edit dan hapus. Laporan rugi laba menampilkan biaya berdasarkan tanggal bayar tanpa menyediakan perubahan data.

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

Login menyediakan tombol untuk menampilkan password dan **Lupa password?**. Untuk reset password, konfigurasikan `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, dan `SMTP_FROM` di `backend/.env`, lalu mulai ulang backend. Tautan dikirim ke email akun, berlaku satu jam dan hanya dapat digunakan sekali. Setelah password diubah, semua sesi akun tersebut keluar. Permintaan reset dibatasi per IP; pembatasan dan sesi tersimpan di memori proses. Jangan membagikan kredensial SMTP atau tautan reset.

Aplikasi Android berada di `D:\app-dev\Android\WS-DIST`. Login Pengiriman menggunakan akun **Master > Driver**, sedangkan login FSA menggunakan akun **Master > Salesman**; nomor dengan awalan `0` dan `+62` diperlakukan sama. Jika nomor dipakai beberapa akun aktif dengan peran yang sama, login ditolak sampai admin memperbaiki nomor duplikat. Admin mengatur rute FSA di **Tools > Register Rute**. Salesman dapat mendaftarkan customer lewat **Daftar customer** dengan nama wajib, telepon dan alamat opsional, serta koordinat opsional yang diisi berpasangan. Kunjungan customer di luar rute tetap dapat dicatat dari halaman tersebut. Melalui **Update customer**, salesman dapat mengubah nama, nomor telepon, dan alamat customer tanpa mengubah koordinat. Aplikasi memakai API backend dan tidak mengakses database secara langsung. Pemulihan password melalui OTP belum tersedia; admin dapat mengatur ulang password dari formulir edit masing-masing akun.

Kode halaman master produk berada di `frontend/master/product/master-product.js`, halaman supplier di `frontend/master/supplier/master-supplier.js`, dan halaman UOM di `frontend/master/uom/master-uom.js`; ketiganya dimuat oleh shell frontend. Folder `frontend/master/customer` disediakan untuk halaman customer.
Halaman pembelian berada di `frontend/transaksi/pembelian/pembelian.js`; halaman penerimaan barang tetap terpisah.

Penjualan yang sudah dibayar berlebih akibat retur menampilkan nilai pengembalian dana yang perlu ditangani; aplikasi ini belum mencatat transaksi kas refund secara terpisah.

Untuk pengujian integrasi produk, atur `WS_DIST_TEST_DATABASE_URL` ke server PostgreSQL pengujian dengan izin membuat database, lalu jalankan `node test\products.integration.cjs` dari folder backend. Pengujian membuat dan menghapus database sementara tersendiri.
Untuk menguji reset password dengan SMTP lokal tiruan dan database sementara, gunakan konfigurasi pengujian yang sama lalu jalankan `node test\password-reset.integration.cjs`.
Untuk menguji laporan rugi laba dan biaya operasional, gunakan konfigurasi pengujian yang sama lalu jalankan `node test\profit-loss.integration.cjs`.
