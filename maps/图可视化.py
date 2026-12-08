
import json
import networkx as nx
import matplotlib.pyplot as plt

# =========================
# 1. 读取 JSON
# =========================

INPUT_FILE = "star-500.json"

with open(INPUT_FILE, "r", encoding="utf-8") as f:
    data = json.load(f)

nodes = data["nodes"]
edges = data["edges"]

# =========================
# 2. 创建无向图
# =========================

G = nx.Graph()

for node in nodes:
    G.add_node(node["id"])

G.add_edges_from(edges)

# =========================
# 3. 读取节点坐标
# =========================

pos = {
    node["id"]: (node["x"], node["y"])
    for node in nodes
}

# =========================
# 4. 绘制图形
# =========================

plt.figure(figsize=(14, 14))

# 绘制边
nx.draw_networkx_edges(
    G,
    pos,
    edge_color="gray",
    alpha=0.45,
    width=0.8
)

# 绘制节点
nx.draw_networkx_nodes(
    G,
    pos,
    node_size=35,
    node_color="dodgerblue",
    alpha=0.9
)

# 显示节点 ID（500 个节点比较拥挤，默认关闭）
# nx.draw_networkx_labels(G, pos, font_size=6)

plt.title("Star-500 Graph Visualization")

plt.axis("off")
plt.tight_layout()

# 显示窗口
plt.show()
