# ランタイムの debian:bookworm-slim と glibc を揃えるため bookworm 版に固定
FROM rust:1.100-slim-bookworm AS builder
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    pkg-config libssl-dev ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Cache dependencies first (Cargo.lock pins exact versions for reproducible builds)
# このクレートの成果物を cargo clean で消してから仮の main を消す (ファイルを直接消すと、cargo の版で置き場所が変わったときに
# 仮の main のままのバイナリが残る。Rust 1.100 で起きた)
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && echo "fn main() {}" > src/main.rs && \
    cargo build --release --locked && \
    cargo clean --release --locked -p expense_api && rm -rf src

COPY src ./src
# 仮の main (数百 KB) のまま進まないよう、できたバイナリの大きさを確かめる
RUN cargo build --release --locked && \
    test "$(stat -c %s target/release/expense_api)" -gt 2000000

FROM debian:bookworm-slim
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates libssl3 \
    tesseract-ocr tesseract-ocr-jpn tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/target/release/expense_api /usr/local/bin/expense_api

RUN mkdir -p /data/uploads
ENV UPLOAD_DIR=/data/uploads

EXPOSE 8080
CMD ["expense_api"]
