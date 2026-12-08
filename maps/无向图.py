
import json
import numpy as np

# =========================
# 配置
# =========================

INPUT_FILE = "star-500.json"
OUTPUT_FILE = "star-500-layout.json"

WIDTH = 1000
HEIGHT = 1000
ITERATIONS=1000

np.random.seed(42)

# =========================
# 读取图
# =========================

with open(INPUT_FILE, "r", encoding="utf-8") as f:
    graph = json.load(f)

nodes = graph["nodes"]
edges = np.array(graph["edges"], dtype=int)

n = len(nodes)

# =========================
# 初始化：椭圆云团
# =========================

center = np.array([WIDTH / 2, HEIGHT / 2])

positions = np.random.normal(
    loc=center,
    scale=[WIDTH * 0.19, HEIGHT * 0.19],
    size=(n, 2)
)

k = np.sqrt(WIDTH * HEIGHT / n)

# =========================
# 力导向布局
# =========================

for iteration in range(ITERATIONS):

    delta = (
        positions[:, None, :]
        - positions[None, :, :]
    )

    distance = np.linalg.norm(delta, axis=2)
    distance = np.maximum(distance, 0.1)

    np.fill_diagonal(distance, np.inf)

    # 节点排斥
    repulsion = (
        delta * (k * k / distance**2)[:, :, None]
    )

    force = repulsion.sum(axis=1)

    # 连边吸引
    if len(edges):

        src = edges[:, 0]
        dst = edges[:, 1]

        edge_delta = positions[dst] - positions[src]

        edge_distance = np.linalg.norm(
            edge_delta, axis=1
        )

        attraction = (
            edge_delta * (edge_distance / k)[:, None]
        )

        np.add.at(force, src, attraction)
        np.add.at(force, dst, -attraction)

    # 柔性椭圆约束
    normalized = (positions - center) / np.array([
        WIDTH * 0.42,
        HEIGHT * 0.42
    ])

    radius = np.linalg.norm(normalized, axis=1)

    outside = np.maximum(radius - 0.85, 0)

    boundary_force = (
        normalized
        * outside[:, None]
        * 2.0
    )

    force -= boundary_force

    # 温度衰减
    temperature = 10 * (
        1 - iteration / ITERATIONS
    ) + 0.2

    force_length = np.linalg.norm(
        force, axis=1, keepdims=True
    )

    force_length = np.maximum(force_length, 0.001)

    movement = (
        force / force_length
    ) * np.minimum(force_length, temperature)

    positions += movement

    if iteration % 50 == 0:
        print(f"布局进度: {iteration}/{ITERATIONS}")

# =========================
# 平移缩放到画布
# 不改变内部形状
# =========================

minimum = positions.min(axis=0)
maximum = positions.max(axis=0)

span = np.maximum(maximum - minimum, 1)

scale = min(
    (WIDTH - 100) / span[0],
    (HEIGHT - 100) / span[1]
)

positions = (
    positions - (minimum + maximum) / 2
) * scale + center

# =========================
# 保存 JSON
# =========================

for i, node in enumerate(nodes):
    node["x"] = round(float(positions[i, 0]), 2)
    node["y"] = round(float(positions[i, 1]), 2)

graph["width"] = WIDTH
graph["height"] = HEIGHT

with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
    json.dump(graph, f, ensure_ascii=False, indent=2)

print("完成！")
print("输出:", OUTPUT_FILE)
