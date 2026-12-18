FROM rust:1-bookworm AS build
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src/ src/
COPY web/address-terms.json web/
RUN cargo build --release --locked --bin pilo

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --home-dir /app pilo \
    && install -d -o pilo -g pilo /app/.pilo
WORKDIR /app
COPY --from=build /build/target/release/pilo /usr/local/bin/pilo
COPY data/ data/
COPY web/ web/
COPY icon.png .
ENV PILO_BIND=0.0.0.0 PILO_SECURE_COOKIES=1
USER pilo
EXPOSE 4317
VOLUME ["/app/.pilo"]
ENTRYPOINT ["pilo"]
