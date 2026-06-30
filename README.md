# Hệ thống Thời Khóa Biểu — Flask + SQLite

## Yêu cầu
- Python 3.10+
- pip

## Cài đặt nhanh (local test)

```bash
cd tkb_flask
pip install -r requirements.txt
python wsgi.py
# Mở trình duyệt: http://localhost:5000
```

## Deploy lên VPS / Ubuntu Server

### 1. Upload code lên server
```bash
scp -r tkb_flask/ user@your-server:/home/user/tkb_flask
```

### 2. Cài đặt trên server
```bash
cd tkb_flask
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt

# Tạo database lần đầu
python3 -c "from app import init_db; init_db()"
```

### 3. Chạy với Gunicorn (production)
```bash
gunicorn wsgi:app -w 4 -b 0.0.0.0:5000 --timeout 120
```

### 4. Cấu hình Nginx (khuyến nghị)

Tạo file `/etc/nginx/sites-available/tkb`:
```nginx
server {
    listen 80;
    server_name your-domain.com;

    client_max_body_size 20M;

    location / {
        proxy_pass http://127.0.0.1:5000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_read_timeout 120;
    }

    location /static/ {
        alias /home/user/tkb_flask/static/;
        expires 1d;
    }
}
```

```bash
ln -s /etc/nginx/sites-available/tkb /etc/nginx/sites-enabled/
nginx -t && systemctl restart nginx
```

### 5. Chạy tự động với Systemd

Tạo `/etc/systemd/system/tkb.service`:
```ini
[Unit]
Description=Hệ thống Thời Khóa Biểu
After=network.target

[Service]
User=user
WorkingDirectory=/home/user/tkb_flask
Environment="PATH=/home/user/tkb_flask/venv/bin"
ExecStart=/home/user/tkb_flask/venv/bin/gunicorn wsgi:app -w 4 -b 127.0.0.1:5000 --timeout 120
Restart=always

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload
systemctl enable tkb
systemctl start tkb
systemctl status tkb
```

### 6. HTTPS với Let's Encrypt (tùy chọn nhưng khuyến nghị)
```bash
apt install certbot python3-certbot-nginx
certbot --nginx -d your-domain.com
```

## Thêm logo trường

Copy file logo vào: `static/img/logo.png`

## Backup dữ liệu

Toàn bộ dữ liệu nằm trong file `tkb.db`:
```bash
cp tkb.db tkb_backup_$(date +%Y%m%d).db
```

## Cấu trúc thư mục

```
tkb_flask/
├── app.py            ← Flask app + API routes
├── wsgi.py           ← Entry point cho Gunicorn
├── requirements.txt
├── tkb.db            ← SQLite database (tạo tự động khi khởi động)
├── templates/
│   └── index.html    ← Single-page HTML
└── static/
    ├── css/style.css ← Stylesheet
    ├── js/app.js     ← Frontend JavaScript
    └── img/logo.png  ← Logo trường (cần thêm thủ công)
```
