#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <arpa/inet.h>
#include <pthread.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdarg.h>

#include "car.h"     // Vehicle logic
#include "auth.h"    // Authentication
#include "protocol.h" // PTT protocol

#include "logger.h"
#define printf(...) log_printf(__VA_ARGS__)

// ====== Globals ======
#define MAX_CLIENTS 10
int clients_fds[MAX_CLIENTS];
int num_clients = 0;
struct CarState car;
pthread_mutex_t clients_lock = PTHREAD_MUTEX_INITIALIZER;
pthread_mutex_t car_lock = PTHREAD_MUTEX_INITIALIZER;

// PTT v2 — see protocol.h

// ====== Client registry ======
bool add_client(int client_fd) {
    bool added = false;
    pthread_mutex_lock(&clients_lock);
    for (int i = 0; i < MAX_CLIENTS; i++) {
        if (clients_fds[i] == 0) {
            clients_fds[i] = client_fd;
            num_clients++;
            added = true;
            printf("[CLIENTS] Client fd=%d added. Total: %d\n", client_fd, num_clients);
            break;
        }
    }
    pthread_mutex_unlock(&clients_lock);
    return added;
}

void remove_client(int client_fd) {
    pthread_mutex_lock(&clients_lock);
    for (int i = 0; i < MAX_CLIENTS; i++) {
        if (clients_fds[i] == client_fd) {
            clients_fds[i] = 0;
            num_clients--;
            printf("[CLIENTS] Client fd=%d removed. Total: %d\n", client_fd, num_clients);
            break;
        }
    }
    pthread_mutex_unlock(&clients_lock);
}

// ====== Sending ======
// MSG_NOSIGNAL: a client that vanished must not take the whole server down with SIGPIPE
bool send_ptt(int fd, const char *action, const char *data, int flags) {
    ProtocolMessage msg;
    char buffer[170];
    create_message(&msg, action, data);
    serialize_message(msg, buffer);
    return send(fd, buffer, strlen(buffer), MSG_NOSIGNAL | flags) == FRAME_SIZE;
}

void send_state(int fd) {
    char data[150];
    pthread_mutex_lock(&car_lock);
    generateCarTelemetry(car, data, sizeof(data));
    pthread_mutex_unlock(&car_lock);
    send_ptt(fd, ACTION_DATA, data, 0);
}

void broadcast_state() {
    char data[150];
    pthread_mutex_lock(&car_lock);
    generateCarTelemetry(car, data, sizeof(data));
    pthread_mutex_unlock(&car_lock);

    // Send only to authenticated sockets; a slow one is skipped, not waited for
    pthread_mutex_lock(&clients_lock);
    for (int i = 0; i < MAX_CLIENTS; i++) {
        int fd = clients_fds[i];
        if (fd > 0 && get_session_by_fd(fd) && !send_ptt(fd, ACTION_DATA, data, MSG_DONTWAIT)) {
            printf("[TELEMETRY] Could not send to fd=%d\n", fd);
        }
    }
    pthread_mutex_unlock(&clients_lock);
}

// ====== One message. Returns false to close the connection ======
bool handle_message(int fd, const ProtocolMessage *msg, const char *ip, int port, int *err_count) {
    // Credentials never reach the log
    bool is_login = strcmp(msg->action, ACTION_LOGIN) == 0;
    printf("[THREAD] fd=%d Action=%s Data=%s\n", fd, msg->action, is_login ? "(hidden)" : msg->data);

    if (strcmp(msg->action, ACTION_STATUS) == 0) {
        if (strncmp(msg->data, "OK", 2) == 0) {
            *err_count = 0;
        } else if (strncmp(msg->data, "ERROR", 5) == 0 && ++*err_count > 2) {
            printf("[STATUS] Connection closed (fd=%d) - error limit\n", fd);
            return false;
        }
        return true;
    }

    if (is_login) {
        char username[MAX_USERNAME] = {0}, password[MAX_PASSWORD] = {0};
        UserRole role;
        parse_login_data(msg->data, username, password);

        if (!authenticate_user(username, password, &role)) {
            printf("[AUTH] Login failed: user='%s' fd=%d\n", username, fd);
            send_ptt(fd, ACTION_ERROR, RESP_AUTH_FAIL, 0);
            return true;
        }

        remove_session(fd); // signing in again on the same socket replaces the session
        Session *session = create_session(fd, username, role, ip, port);
        if (!session) {
            printf("[AUTH] No free sessions for fd=%d\n", fd);
            send_ptt(fd, ACTION_ERROR, RESP_SERVER_FULL, 0);
            return false;
        }

        char response[150];
        snprintf(response, sizeof(response), "%s;role=%s;token=%s",
                 RESP_AUTH_OK, role == ROLE_ADMIN ? "ADMIN" : "OBSERVER", session->token);
        send_ptt(fd, ACTION_OK, response, 0);
        send_state(fd); // no need to wait for the next broadcast
        printf("[AUTH] Login successful: %s (role=%d) fd=%d\n", username, role, fd);
        return true;
    }

    // ====== Everything else needs a session ======
    Session *session = get_session_by_fd(fd);
    if (!session) {
        printf("[AUTH] Unauthenticated access attempt: fd=%d\n", fd);
        send_ptt(fd, ACTION_DENIED, "NOT_AUTHENTICATED", 0);
        return true;
    }

    bool is_command = strcmp(msg->action, ACTION_COMMAND) == 0;
    bool is_list = strcmp(msg->action, ACTION_LIST) == 0;

    if ((is_command || is_list) && session->role != ROLE_ADMIN) {
        printf("[AUTH] %s lacks permission for %s fd=%d\n", session->username, msg->action, fd);
        send_ptt(fd, ACTION_DENIED, RESP_PERM_DENIED, 0);
    } else if (is_command) {
        pthread_mutex_lock(&car_lock);
        bool done = updateCarTelemetry(&car, msg->data);
        pthread_mutex_unlock(&car_lock);

        printf("[COMMAND] %s '%s' by %s fd=%d\n", done ? "Executed" : "Rejected", msg->data, session->username, fd);
        send_ptt(fd, done ? ACTION_OK : ACTION_ERROR, done ? RESP_CMD_OK : RESP_CMD_FAIL, 0);
        if (done) broadcast_state(); // everyone sees the change right away
    } else if (is_list) {
        char users_list[150];
        get_active_users_list(users_list, sizeof(users_list));
        send_ptt(fd, ACTION_OK, users_list, 0);
    } else if (strncmp(msg->data, "EXIT", 4) == 0) {
        printf("[THREAD] Client %s requested disconnect.\n", session->username);
        return false;
    }
    return true;
}

// ====== Per-client thread ======
void *handle_client(void *arg) {
    int client_fd = *(int *)arg;
    free(arg);

    struct sockaddr_in client_addr;
    socklen_t addr_len = sizeof(client_addr);
    memset(&client_addr, 0, sizeof(client_addr));
    getpeername(client_fd, (struct sockaddr *)&client_addr, &addr_len);
    char client_ip[16];
    inet_ntop(AF_INET, &client_addr.sin_addr, client_ip, sizeof(client_ip));
    int client_port = ntohs(client_addr.sin_port);

    printf("[THREAD] Client connected (fd=%d) from %s:%d\n", client_fd, client_ip, client_port);

    if (!add_client(client_fd)) {
        send_ptt(client_fd, ACTION_ERROR, RESP_SERVER_FULL, 0);
        close(client_fd);
        return NULL;
    }

    // TCP is a stream: one read can bring half a message or several of them
    char buffer[1024];
    int used = 0, err_count = 0;
    bool active = true;

    while (active) {
        int bytes = read(client_fd, buffer + used, sizeof(buffer) - 1 - used);
        if (bytes <= 0) {
            printf("[THREAD] Client (fd=%d) disconnected.\n", client_fd);
            break;
        }
        used += bytes;
        buffer[used] = '\0';

        ProtocolMessage msg;
        int consumed;
        while (active && (consumed = next_message(buffer, used, &msg)) != 0) {
            if (consumed < 0) {
                printf("[THREAD] Invalid message from fd=%d\n", client_fd);
                send_ptt(client_fd, ACTION_ERROR, RESP_INVALID, 0);
                consumed = -consumed;
            } else {
                active = handle_message(client_fd, &msg, client_ip, client_port, &err_count);
            }
            used -= consumed;
            memmove(buffer, buffer + consumed, used + 1);
        }
    }

    remove_session(client_fd);
    remove_client(client_fd);
    close(client_fd);
    return NULL;
}

void *send_telemetry(void *arg) {
    (void)arg;
    while (1) {
        sleep(10);
        pthread_mutex_lock(&car_lock);
        restCar(&car);
        pthread_mutex_unlock(&car_lock);
        broadcast_state();
    }
    return NULL;
}

// ====== MAIN ======
int main(int argc, char *argv[]) {
    int port = 2000;
    char logfile[256] = "server.log";
    
    if (argc >= 2) {
        port = atoi(argv[1]);
        if (port <= 0 || port > 65535) {
            fprintf(stderr, "Error: Invalid port. Must be 1–65535\n");
            fprintf(stderr, "Usage: %s <port> <logfile>\n", argv[0]);
            fprintf(stderr, "Example: %s 2000 server.log\n", argv[0]);
            exit(EXIT_FAILURE);
        }
    }
    
    if (argc >= 3) {
        strncpy(logfile, argv[2], sizeof(logfile) - 1);
        logfile[sizeof(logfile) - 1] = '\0';
    }
    
    init_logger(logfile);
    
    for (int i = 0; i < MAX_CLIENTS; i++) {
        clients_fds[i] = 0;
    }

    initCar(&car);
    init_auth_system();
    
    printf("==============================================\n");
    printf("   NETDRIVE SERVER - PTT v2\n");
    printf("==============================================\n");
    printf("Port: %d\n", port);
    printf("Log file: %s\n", logfile);
    printf("Default accounts:\n");
    printf("  - admin / admin123 (ADMIN)\n");
    printf("  - observer / observer123 (OBSERVER)\n");
    printf("  - user1 / pass1 (OBSERVER)\n");
    printf("  - root / root (ADMIN)\n");
    printf("==============================================\n\n");

    int server_fd;
    struct sockaddr_in server_addr, client_addr;
    socklen_t client_len = sizeof(client_addr);

    server_fd = socket(AF_INET, SOCK_STREAM, 0);
    if (server_fd < 0) { perror("socket failed"); exit(EXIT_FAILURE); }

    int reuse = 1; // restart without waiting for the old port to expire
    setsockopt(server_fd, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof(reuse));

    memset(&server_addr, 0, sizeof(server_addr));
    server_addr.sin_family = AF_INET;
    server_addr.sin_port = htons(port);
    server_addr.sin_addr.s_addr = INADDR_ANY;

    if (bind(server_fd, (struct sockaddr *)&server_addr, sizeof(server_addr)) < 0) {
        perror("bind failed");
        close(server_fd);
        exit(EXIT_FAILURE);
    }

    if (listen(server_fd, 5) < 0) {
        perror("listen failed");
        close(server_fd);
        exit(EXIT_FAILURE);
    }

    printf("[SERVER] Listening on port %d...\n", port);

    pthread_t broadcast_thread;
    pthread_create(&broadcast_thread, NULL, send_telemetry, NULL);
    pthread_detach(broadcast_thread); 

    while (1) {

        int *client_fd = malloc(sizeof(int));
        *client_fd = accept(server_fd, (struct sockaddr *)&client_addr, &client_len);

        if (*client_fd < 0) {
            perror("accept failed");
            free(client_fd);
            continue;
        }

        printf("[SERVER] New client connected (fd=%d)\n", *client_fd);

        // handle_client owns and frees client_fd from here on
        pthread_t tid;
        if (pthread_create(&tid, NULL, handle_client, client_fd) != 0) {
            perror("pthread_create failed");
            close(*client_fd);
            free(client_fd);
            continue;
        }
        pthread_detach(tid);
    }

    close(server_fd);
    return 0;
}